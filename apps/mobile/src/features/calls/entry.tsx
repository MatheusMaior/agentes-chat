import {
  callRingEndedOf,
  callRingingOf,
  callRingOf,
  callRingOverOf,
  holdMySeat,
  keys,
  type Me,
  seatAsked,
  useChannels,
  useControlTakenOver,
  useDms,
} from "@agenteschat/client";
import { canTalk } from "@agenteschat/client/lib/audience";
import { inCallWords } from "@agenteschat/client/lib/call-card";
import { rejoinIsOver } from "@agenteschat/client/lib/call-reconnect";
import { callSeats, seatedIn } from "@agenteschat/client/lib/call-seat";
import { answerWithin, errorText } from "@agenteschat/client/lib/errors";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { type Href, usePathname } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { pushOpens } from "@/lib/org-choice";
import { clearShownPushes } from "@/lib/push";
import { usePlace } from "@/lib/server";
import { useRealtime } from "@/providers/realtime";
import { Button, FacePile, type HeaderMenuItem, LineIcon, liquidHere, Text, TOOL_H, useTheme, useToast } from "@/ui";
import { ComposerBackdrop } from "@/ui/Composer";
import { composerGlass } from "@/ui/field-surface";
import { router } from "@/ui/navigation";
import { controlRadius } from "@/ui/radius";
import { SPACE } from "@/ui/rhythm";
import { Face } from "../shared/Face";
import { useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { useSurface } from "../shared/parts";
import { useCallAiBefore } from "./CallAi";
import {
  clockStart,
  homeCalls,
  inElsewhere,
  JOIN_LIMIT_MS,
  liveCallIn,
  offersCall,
  ringOfCall,
  ringsHere,
  roomIdentities,
  stripFaces,
} from "./logic";
import { callPageStarts, useCallPageUp } from "./page";
import { callKeys, readCall, useCall, useCallPresence, useCalls, useCallsAvailable, useLiveCalls } from "./queries";
import { RecordingDotSaid } from "./RecordingMark";
import { isCapturing, liveRecordingOf } from "./recording";
import {
  endRing,
  endUnnamedRing,
  isRingDrawn,
  type RingHeard,
  ringsUp,
  setInCallOn,
  startRing,
  useRing,
} from "./rings";
import type { CallsApi } from "./routes";
import {
  type CallSession,
  callLeft,
  callNow,
  joinCall,
  noteOngoing,
  ringBackWhile,
  useCallNameIn,
  useCallSession,
  useInCall,
} from "./session";
import type { CallFrom } from "./sound-rules";
import { onRingOver } from "./system-ring";
import type { CallView } from "./types";

/** This phone's call isn't of what the app has on screen: another workspace, or another account or server. */
export function useCallElsewhere(session: CallSession | null): boolean {
  const orgId = useOrgId();
  const place = usePlace();
  return session !== null && (session.orgId !== orgId || session.place !== place);
}

/** This phone's call as its workspace's server has it: unknown while another is on screen, which has no such call. */
export function useSessionCall(session: CallSession | null): CallView | undefined {
  const elsewhere = useCallElsewhere(session);
  return useCall(session && session.status !== "ended" && !elsewhere ? session.callId : null).data;
}

/** Whether this phone is in that call. */
function useSessionIn(callId: string | undefined): boolean {
  const session = useCallSession();
  return session !== null && session.status !== "ended" && session.callId === callId;
}

/**
 * Tells whoever had control of an agent's computer in the call that someone else there took it over, and who. Mounted
 * once, in the signed-in app, in a leaf of its own: the call's session changes several times a second.
 */
export function ControlTakenOver() {
  const { t } = useTranslation();
  const toast = useToast();
  const dir = useDirectory();
  const session = useCallSession();
  const call = useSessionCall(session);
  useControlTakenOver(call, useMeId() ?? "", (agentId, userId) =>
    toast({
      title: t("call.control.takenOver", {
        person: dir.nameOf({ type: "person", id: userId }) || t("channel.unknownPerson"),
        agent: dir.anyAgent(agentId)?.name ?? t("channel.unknownAgent"),
      }),
      icon: "person",
      face: <Face who={{ type: "person", id: userId }} size={24} live={false} />,
    }),
  );
  return null;
}

/** The caller's ring while a direct call placed on this phone is calling someone, whatever screen is open. */
export function CallerRing() {
  const session = useCallSession();
  const meId = useMeId() ?? "";
  const calling = session?.started && session.status === "connected" ? session : null;
  const call = useSessionCall(calling);
  const rings = Boolean(calling) && callSeats(call, roomIdentities(calling?.members ?? []), meId).tone;
  useEffect(() => ringBackWhile(rings), [rings]);
  return null;
}

/**
 * Where a call happens, in words: a channel's name, who a DM is with, what this phone's own call there already knew of
 * it while the lists come, or "Direct call" for a guest in it.
 */
export function useCallPlace(channelId: string | undefined, guest = false): string {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const channels = useChannels(orgId);
  const dms = useDms(orgId);
  const known = useCallNameIn(channelId);
  if (!channelId) return "";
  const dm = dms.data?.find((d) => d.channelId === channelId);
  if (dm) return dm.with.name;
  const channel = channels.data?.find((c) => c.id === channelId);
  return channel ? `#${channel.name}` : known || (guest ? t("call.guestName") : "");
}

/**
 * Tells this phone's call its name, once the lists that hold it are here, its clock and whom a direct one is with, while
 * its own workspace is on screen: the call keeps them for wherever the app goes next.
 */
export function OngoingCallNotice() {
  const session = useCallSession();
  const elsewhere = useCallElsewhere(session);
  const meId = useMeId() ?? "";
  const place = useCallPlace(session?.channelId, session?.guest);
  const face = useDms(useOrgId()).data?.find((d) => d.channelId === session?.channelId)?.with.id;
  const call = useSessionCall(session);
  const joined = session?.startedAt ?? 0;
  const line = callSeats(call, roomIdentities(session?.members ?? []), meId);
  const since = line.ringing ? 0 : clockStart(line, joined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the next join is told again, of this same call too.
  useEffect(() => {
    if (!elsewhere) noteOngoing(place, since, face);
  }, [elsewhere, joined, place, since, face]);
  return null;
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
 * This phone asks for my seat in that conversation's call: until it is in it, no list says the seat is another device's,
 * unless one of mine is in the call already. Returns what ends that, told what the asking `failed` with.
 */
function askingForSeat(qc: QueryClient, calls: CallsApi, orgId: string, channelId: string, meId: string) {
  const live = liveCallIn(qc.getQueryData<CallView[]>(callKeys.live(orgId)), channelId);
  if (live && inElsewhere(live, meId, null)) return () => undefined;
  const asked = { orgId, channelId, meId };
  const release = holdMySeat(asked);
  return (failed?: unknown) => seatAsked(release, asked, calls, failed);
}

/**
 * Starts the conversation's call or joins the one live there, then opens it. A server or workspace without calls
 * answers `call.unavailable`: said in the person's words, nothing else changes. Started from the page of a call that
 * ended, the new one shows there.
 */
export function useStartCall() {
  const calls = useCalls();
  const here = usePlace();
  const orgId = useOrgId();
  const meId = useMeId();
  const qc = useQueryClient();
  const toast = useToast();
  const { t, i18n } = useTranslation();
  const [pending, setPending] = useState(false);
  const start = useCallback(
    async (channelId: string, guestId?: string) => {
      const on = callNow();
      if (on && on.channelId === channelId && on.status !== "ended") {
        router.push(`/call/${on.callId}`);
        return;
      }
      if (pending || !meId) return;
      setPending(true);
      const seat = askingForSeat(qc, calls, orgId, channelId, meId);
      let failed: unknown;
      try {
        await callLeft();
        const answer = await answerWithin(
          calls.start(orgId, channelId, `phone-${Date.now().toString(36)}`),
          JOIN_LIMIT_MS,
        );
        qc.setQueryData(callKeys.call(orgId, answer.call.id), answer.call);
        void qc.invalidateQueries({ queryKey: callKeys.live(orgId) });
        router.push(`/call/${answer.call.id}`);
        if (guestId)
          void calls
            .invitePerson(orgId, answer.call.id, guestId)
            .catch((error) => toast({ title: errorText(t, error, i18n.language), icon: "x" }));
        await joinCall({
          place: here,
          calls,
          orgId,
          callId: answer.call.id,
          channelId,
          meId,
          join: answer.join,
          kind: answer.call.kind,
          guest: answer.call.guest,
        });
      } catch (error) {
        failed = error;
        toast({ title: errorText(t, error, i18n.language), icon: "x" });
      } finally {
        seat(failed);
        setPending(false);
      }
    },
    [calls, orgId, meId, qc, toast, t, i18n.language, pending, here],
  );
  return { start, pending };
}

/** A call that rings or is live and not joined yet: its room's token asked, then joined. `from`: its ring, answered. */
export function useJoinCall() {
  const calls = useCalls();
  const here = usePlace();
  const orgId = useOrgId();
  const meId = useMeId();
  const qc = useQueryClient();
  const toast = useToast();
  const { t, i18n } = useTranslation();
  const [pending, setPending] = useState(false);
  const join = useCallback(
    async (callId: string, channelId?: string, from?: CallFrom) => {
      if (pending || !meId) return;
      setPending(true);
      let seat: ReturnType<typeof askingForSeat> | undefined;
      let failed: unknown;
      try {
        await callLeft();
        const queryKey = callKeys.call(orgId, callId);
        // A guest's ring doesn't say which conversation the call is of: the call does.
        const call = channelId
          ? qc.getQueryData<CallView>(queryKey)
          : await answerWithin(
              qc.fetchQuery({ queryKey, queryFn: () => readCall(calls, orgId, callId) }),
              JOIN_LIMIT_MS,
            );
        const on = channelId ?? call?.channelId;
        if (!on) return;
        seat = askingForSeat(qc, calls, orgId, on, meId);
        const answer = await answerWithin(calls.token(orgId, callId), JOIN_LIMIT_MS);
        const guest = call?.guest;
        await joinCall({ place: here, calls, orgId, callId, channelId: on, meId, join: answer, guest, from });
      } catch (error) {
        failed = error;
        toast({ title: errorText(t, error, i18n.language), icon: "x" });
      } finally {
        seat?.(failed);
        setPending(false);
      }
    },
    [calls, orgId, meId, qc, toast, t, i18n.language, pending, here],
  );
  return { join, pending };
}

/**
 * The conversation's "Call" in its bar's "…" menu (first among what has no room on the bar), or null where it has none:
 * calls off for the workspace, a thread, a channel that isn't a voice one, an agent that doesn't answer me.
 */
export function useCallEntry(o: {
  channelId: string;
  thread: boolean;
  dm: boolean;
  voice: boolean;
  /** A DM's agent: its AI not answering now shows under the choice, which starts the call all the same. */
  agentId?: string | null | undefined;
}): HeaderMenuItem | null {
  const { t } = useTranslation();
  const available = useCallsAvailable();
  const { start } = useStartCall();
  // An agent that doesn't answer me takes no call of mine either.
  const answersMe = canTalk(useDirectory().agentById.get(o.agentId ?? ""));
  const shown = answersMe && offersCall({ available, thread: o.thread, dm: o.dm, voice: o.voice });
  const live = liveCallIn(useLiveCalls(shown).data, o.channelId);
  const cantAnswer = useCallAiBefore(shown && Boolean(o.agentId));
  const inIt = useSessionIn(live?.id);
  // Lodi is in an outside meeting from here: its card has the way out, and nobody joins that call.
  if (!shown || live?.meetingId) return null;
  return {
    label: t(`mobile.phoneCall.${inIt ? "returnToCall" : live ? "joinCall" : "call"}`),
    sub: (o.agentId && cantAnswer(o.agentId)) || undefined,
    icon: "call",
    sf: "phone",
    section: "work",
    onPress: () => void start(o.channelId),
  };
}

/**
 * Over the composer, while a call this phone isn't in is on in this conversation: who is in it, and Join. Null when
 * there is none.
 */
export function useCallStrip(channelId: string, enabled: boolean) {
  const { t } = useTranslation();
  const theme = useTheme();
  const { colors } = theme;
  // On the field's glass where the field is glass, as the reply above it: one piece with the composer, never a white slab.
  const glass = composerGlass(liquidHere, theme);
  const available = useCallsAvailable();
  const live = liveCallIn(useLiveCalls(enabled && available).data, channelId);
  const { start, pending } = useStartCall();
  const meId = useMeId() ?? "";
  const mine = useSessionIn(live?.id);
  return useMemo(() => {
    if (!enabled || !available || !live || live.meetingId || mine) return null;
    const elsewhere = inElsewhere(live, meId, null);
    const count = seatedIn(live, meId).length;
    const { ringing } = callSeats(live, null, meId);
    return (
      <View style={[styles.strip, glass ? null : { backgroundColor: colors.raised, borderColor: colors.line }]}>
        {glass ? <ComposerBackdrop radius={STRIP_RADIUS} /> : null}
        <View style={styles.stripWords}>
          <View style={styles.stripLine}>
            {isCapturing(liveRecordingOf(live)) ? <RecordingDotSaid /> : null}
            <Text variant="subhead" numberOfLines={2} style={styles.stripText}>
              {ringing
                ? t("call.ringing")
                : elsewhere
                  ? t("mobile.phoneCall.inElsewhere")
                  : t("mobile.phoneCall.liveHere", { count })}
            </Text>
          </View>
          <StripFaces call={live} />
        </View>
        <Button
          variant="primary"
          size="sm"
          label={t(elsewhere ? "mobile.phoneCall.joinHere" : "mobile.phoneCall.joinCall")}
          loading={pending}
          onPress={() => void start(channelId)}
        />
      </View>
    );
  }, [enabled, available, live, mine, colors, glass, t, pending, start, channelId, meId]);
}

/**
 * On top of the home, while a call goes on in a conversation this person reads and this phone isn't in it: where, who
 * is in it, and Join. One they are in on another device (a computer) says so first, with Join on this phone.
 */
export function LiveCallNotices() {
  const available = useCallsAvailable();
  const session = useCallSession();
  const meId = useMeId() ?? "";
  const live = useLiveCalls(available).data;
  const here = session && session.status !== "ended" ? session.callId : null;
  const shown = homeCalls(live, meId, here);
  if (!available || shown.length === 0) return null;
  return (
    <View style={styles.homeList}>
      {shown.map(({ call, elsewhere }) => (
        <LiveCallNotice key={call.id} call={call} elsewhere={elsewhere} />
      ))}
    </View>
  );
}

function LiveCallNotice({ call, elsewhere }: { call: CallView; elsewhere: boolean }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const surface = useSurface();
  const place = useCallPlace(call.channelId, call.guest);
  const { start, pending } = useStartCall();
  const count = seatedIn(call, useMeId() ?? "").length;
  const title = elsewhere ? t("mobile.phoneCall.inElsewhereHome") : t("mobile.phoneCall.liveIn", { count });
  return (
    <View style={[styles.homeCard, surface]}>
      <View
        style={styles.homeLine}
        accessible
        accessibilityRole="summary"
        accessibilityLabel={[title, place].filter(Boolean).join(", ")}
      >
        <LineIcon name="call" variant="callout" size={16} color={colors.ok} />
        <View style={styles.homeWords}>
          <Text variant="callout" tone="ink" style={styles.homeTitle}>
            {title}
          </Text>
          {place ? (
            <Text variant="footnote" tone="muted">
              {place}
            </Text>
          ) : null}
        </View>
      </View>
      <StripFaces call={call} />
      <Button
        variant="primary"
        size="sm"
        wide
        label={t(elsewhere ? "mobile.phoneCall.joinHere" : "mobile.phoneCall.joinCall")}
        loading={pending}
        onPress={() => void start(call.channelId)}
      />
    </View>
  );
}

const FACE = 24;

/** Who is in the call, overlapping as every group of faces does: the twin of the web call bar's faces. */
function StripFaces({ call }: { call: CallView }) {
  const { colors } = useTheme();
  const dir = useDirectory();
  const { shown, more } = stripFaces(call, useMeId() ?? "");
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
 * The ring of a call whose screen is up, over once it stopped: as this phone heard it (`rings.ts`), or as the call says
 * where nothing else did (a push opened the screen). `called`: the call says it rings me, put away here or not.
 */
export function useCallRing(
  callId: string,
  { data, error, dataUpdatedAt, errorUpdatedAt }: ReturnType<typeof useCall>,
): { ring: RingHeard | null; rings: boolean; called: boolean } {
  const orgId = useOrgId();
  const meId = useMeId() ?? "";
  const ring = useRing(callId);
  /** Refused: a guest taken out while it rang, or whose call ended. The last answer stays in the cache. */
  const gone = rejoinIsOver(error);
  const said = useMemo(
    () => (data && !gone && ringsHere(data, meId) ? ringOfCall(data, orgId, meId) : null),
    [data, gone, orgId, meId],
  );
  const readAt = Math.max(dataUpdatedAt, errorUpdatedAt);
  useEffect(() => {
    if (said && (!ring || (ring.over && readAt > ring.stopAt))) startRing(said);
    // An older server names no ring, and its word of the end is lost on an app that was away: the call read since has it.
    if (!said && (data || gone) && ring && !ring.ringId && readAt > ring.at) endRing(ring);
  }, [data, gone, said, ring, readAt]);
  const called = said !== null;
  return { ring: ring ?? said, rings: ring ? !ring.over : called, called };
}

/** A call the system asked for before the app had screens to show it on, opened as they come up. */
export function CallAskedEarly() {
  const here = usePathname().startsWith("/call/");
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the app's screens come up.
  useEffect(() => {
    const asked = callPageStarts(here);
    if (asked) router.push(asked as Href, { withAnchor: true });
  }, []);
  return null;
}

/** The call to open once the app is where it is: another server or account draws the whole app anew. */
let next: string | null = null;
export const openCallNext = (callId: string) => {
  next = callId;
};

/**
 * A call ringing for this person while the app is open: its screen comes up (Answer, Decline), whichever workspace of
 * theirs it is in, the way a push opens it when the app is away. Not over a call this phone is already in: what still
 * rings comes up as that one ends. What rang before the live connection was there is asked for each time it comes.
 */
export function useCallRings() {
  const { connection } = useRealtime();
  const calls = useCalls();
  const orgId = useOrgId();
  const qc = useQueryClient();
  const inCall = useInCall();
  useEffect(() => {
    const callId = next;
    next = null;
    if (!callId || callNow()?.callId !== callId) return;
    // Once the app's stacks are up, with the tabs under it.
    const opens = setTimeout(() => router.push(`/call/${callId}`, { withAnchor: true }), 0);
    return () => clearTimeout(opens);
  }, []);
  // Its end came as a push, or it was answered over the lock screen: the live connection may be dead, or the app behind.
  useEffect(() => onRingOver(endRing), []);
  useEffect(() => {
    setInCallOn(inCall ? orgId : null);
    return () => setInCallOn(null);
  }, [inCall, orgId]);
  const pageUp = useCallPageUp();
  useEffect(() => {
    if (inCall || pageUp) return;
    const waits = ringsUp().find((ring) => !isRingDrawn(ring.callId));
    if (waits) router.push(`/call/${waits.callId}`);
  }, [inCall, pageUp]);
  useEffect(() => {
    if (!connection) return;
    let gone = false;
    const show = (ring: RingHeard) => {
      const orgs = qc.getQueryData<Me | null>(keys.me)?.organizations ?? [];
      // One the app doesn't open yet, as its owner still sets it up. In a call it isn't started: its push still shows.
      if (inCall || !pushOpens(orgs, ring.orgId) || !startRing(ring)) return;
      // Joined since this phone last asked: Answer has to find it.
      if (!orgs.some((o) => o.id === ring.orgId)) void qc.invalidateQueries({ queryKey: keys.me });
      if (ring.orgId !== orgId) void qc.invalidateQueries({ queryKey: callKeys.call(ring.orgId, ring.callId) });
      // The call page has one ring at a time: this one comes up as that one goes.
      if (!ringsUp().some((up) => up.callId !== ring.callId && isRingDrawn(up.callId)))
        router.push(`/call/${ring.callId}`);
    };
    const ask = async () => {
      const up = ringsUp();
      // An older server can't say: nothing more rings than what its events told.
      const read = (ringId?: string) => calls.ringing(ringId).catch(() => null);
      const said = await Promise.all(up.length ? up.map((ring) => read(ring.ringId)) : [read()]);
      if (gone) return;
      for (const [i, ring] of up.entries()) if (said[i]?.over) endRing(ring);
      for (const ring of said.findLast((now) => now)?.rings ?? []) show(ring);
    };
    const offs = [
      connection.onUserEvent((event) => {
        const ring = callRingOf(event);
        // Past its end by this phone's clock: come late, or the clock is off. The server knows.
        if (ring) return void (Date.parse(ring.endsAt) > Date.now() ? show(ring) : ask());
        const over = callRingOverOf(event);
        if (over) {
          endRing(over);
          void clearShownPushes(() => [over.ringId]);
          return;
        }
        // The same two from any server, in the workspace on screen alone.
        const ringing = callRingingOf(event);
        const ended = callRingEndedOf(event);
        const callId = ringing?.callId ?? ended;
        if (!callId) return;
        void qc.invalidateQueries({ queryKey: callKeys.call(orgId, callId) });
        void qc.invalidateQueries({ queryKey: callKeys.live(orgId) });
        void qc.invalidateQueries({ queryKey: keys.notifications(orgId) });
        if (ringing) {
          const from = { ...ringing.from, name: "", image: null };
          show({ ...ringing, orgId, orgName: "", kind: ringing.kind ?? "dm", from });
        } else endUnnamedRing(callId);
      }),
      connection.onCatchUp(() => void ask()),
    ];
    // A first connection has no catch-up. In a call nothing would come up: it is asked as that ends, when this runs again.
    let opened = inCall;
    const first = (status: string) => {
      if (opened || status !== "open") return;
      opened = true;
      void ask();
    };
    first(connection.status);
    offs.push(connection.onStatus(first));
    return () => {
      gone = true;
      for (const off of offs) off();
    };
  }, [connection, calls, orgId, qc, inCall]);
}

/** The strip's corner: its button's (a 32 control's) plus the padding between them, concentric with it. */
const STRIP_RADIUS = controlRadius(TOOL_H) + SPACE[3];

const styles = StyleSheet.create({
  // A card of its own over the field, the field's width, its corners round as the field's cards are.
  strip: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[3],
    padding: SPACE[3],
    marginBottom: SPACE[2],
    borderRadius: STRIP_RADIUS,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "transparent",
  },
  stripWords: { flex: 1, minWidth: 0, gap: SPACE[2] },
  stripLine: { flexDirection: "row", alignItems: "center", gap: SPACE[2] },
  stripText: { flex: 1, minWidth: 0 },
  // As the home's other notices (an invitation, a computer being set up): a card under the title, a full-width action.
  homeList: { paddingHorizontal: SPACE[4], paddingTop: SPACE[1], paddingBottom: SPACE[2], gap: SPACE[2] },
  homeCard: { borderRadius: 20, paddingHorizontal: SPACE[4], paddingVertical: SPACE[3], gap: SPACE[3] },
  homeLine: { flexDirection: "row", alignItems: "flex-start", gap: SPACE[2] },
  homeWords: { flex: 1, minWidth: 0, gap: SPACE[1] },
  homeTitle: { fontWeight: "600" },
});
