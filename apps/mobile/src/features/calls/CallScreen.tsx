import { RING_EVERY_MS } from "@agenteschat/client/lib/call-sounds";
import { nearBottom } from "@agenteschat/client/lib/chat";
import { errorText } from "@agenteschat/client/lib/errors";
import { playSound } from "@agenteschat/client/lib/sounds";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking, ScrollView, type ScrollViewInstance, StyleSheet, View } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Button,
  haptics,
  IconButton,
  Notice,
  SheetSurface,
  Text,
  useReducedMotion,
  useTheme,
  useToast,
  weights,
} from "@/ui";
import { goBack, router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { Face } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { useCallPlace, useJoinCall } from "./entry";
import {
  agentsIn,
  callClock,
  callDropOf,
  callerOf,
  columnsFor,
  identityOf,
  ringsHere,
  tilesOf,
  voiceBackOn,
} from "./logic";
import { CallTile, RoundControl } from "./parts";
import { useCall, useCalls } from "./queries";
import {
  type CallSession,
  forgetCall,
  leaveCall,
  markActive,
  reconnectCall,
  setCamera,
  setCaptions,
  setMic,
  setSpeaker,
  useCallSession,
} from "./session";
import type { CallView } from "./types";

/** A caption line's face: the height of its first line, so the words start level with it. */
const CAPTION_FACE = 20;

/**
 * A call, over everything (ADR 0297): it rings here (Decline, Answer), it is on and this phone may join it, this
 * phone is in it (the stage), or it ended. Pulled down, the call goes on and the line over the tabs brings it back.
 */
export function CallScreen({ callId }: { callId: string }) {
  const session = useCallSession();
  const mine = session?.callId === callId ? session : null;
  const call = useCall(callId);
  const meId = useMeId() ?? "";
  useEffect(() => () => forgetCall(), []);
  if (mine && mine.status !== "ended") return <Stage session={mine} call={call.data} />;
  if (mine) return <Ended session={mine} />;
  if (call.isPending) return <SheetSurface>{null}</SheetSurface>;
  if (!call.data) return <SheetSurface>{<LoadFailed onRetry={() => void call.refetch()} />}</SheetSurface>;
  if (ringsHere(call.data, meId)) return <Ring call={call.data} meId={meId} />;
  if (call.data.state === "live") return <Join call={call.data} />;
  return <Ended session={null} />;
}

function Ring({ call, meId }: { call: CallView; meId: string }) {
  const { t, i18n } = useTranslation();
  const calls = useCalls();
  const orgId = useOrgId();
  const toast = useToast();
  const dir = useDirectory();
  const { join, pending } = useJoinCall();
  const [declining, setDeclining] = useState(false);
  const caller = callerOf(call, meId);
  const name = caller ? dir.nameOf({ type: caller.kind, id: caller.id }) : "";
  const place = useCallPlace(call.channelId);
  useEffect(() => {
    playSound("ring");
    haptics.warning();
    const ring = setInterval(() => playSound("ring"), RING_EVERY_MS);
    return () => clearInterval(ring);
  }, []);
  const decline = async () => {
    setDeclining(true);
    try {
      await calls.decline(orgId, call.id);
      goBack();
    } catch (error) {
      toast({ title: errorText(t, error, i18n.language), icon: "x" });
    } finally {
      setDeclining(false);
    }
  };
  const busy = pending || declining;
  return (
    <SheetSurface>
      <View style={styles.centre}>
        {caller ? (
          <RingingFace agent={caller.kind === "agent"}>
            <Face who={{ type: caller.kind, id: caller.id }} size={RING_FACE} />
          </RingingFace>
        ) : null}
        <Text variant="display2" numberOfLines={2} style={styles.centred}>
          {name || place}
        </Text>
        <Text variant="callout" tone="muted" style={styles.centred}>
          {call.kind === "dm" ? t("mobile.phoneCall.ringing") : t("mobile.phoneCall.ringingIn", { place })}
        </Text>
      </View>
      <View style={styles.ringActions}>
        <RoundControl
          icon="callEnd"
          label={t("mobile.phoneCall.decline")}
          danger
          disabled={busy}
          onPress={() => void decline()}
        />
        <RoundControl
          icon="call"
          label={t("mobile.phoneCall.answer")}
          on
          disabled={busy}
          onPress={() => void join(call.id, call.channelId)}
        />
      </View>
    </SheetSurface>
  );
}

const RING_FACE = 120;

/**
 * The caller's face with rings going out from it, as the web's ring dialog; still with reduced motion. The rings take
 * the face's corners: an agent's body has its small bottom-left one.
 */
function RingingFace({ agent, children }: { agent: boolean; children: ReactNode }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  return (
    <View style={styles.ringFace}>
      {reduced ? null : (
        <>
          <RingOut delay={0} color={colors.outline} agent={agent} />
          <RingOut delay={600} color={colors.outline} agent={agent} />
        </>
      )}
      {children}
    </View>
  );
}

function RingOut({ delay, color, agent }: { delay: number; color: string; agent: boolean }) {
  const k = useSharedValue(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: started once, as it mounts.
  useEffect(() => {
    k.value = withDelay(delay, withRepeat(withTiming(1, { duration: 2000, easing: Easing.out(Easing.cubic) }), -1));
  }, []);
  const style = useAnimatedStyle(() => ({ opacity: 0.7 * (1 - k.value), transform: [{ scale: 1 + 0.45 * k.value }] }));
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.ringOut, { borderColor: color }, agent && styles.ringOutAgent, style]}
    />
  );
}

function Join({ call }: { call: CallView }) {
  const { t } = useTranslation();
  const place = useCallPlace(call.channelId);
  const { join, pending } = useJoinCall();
  const count = call.participants.filter((p) => p.state === "in").length;
  return (
    <SheetSurface>
      <View style={styles.centre}>
        <Text variant="display2" numberOfLines={2} style={styles.centred}>
          {place}
        </Text>
        <Text variant="callout" tone="muted" style={styles.centred}>
          {t("mobile.phoneCall.liveHere", { count })}
        </Text>
        <Button
          variant="primary"
          wide
          label={t("mobile.phoneCall.joinCall")}
          loading={pending}
          onPress={() => void join(call.id, call.channelId)}
        />
      </View>
    </SheetSurface>
  );
}

function Ended({ session }: { session: CallSession | null }) {
  const { t } = useTranslation();
  const failed = session?.end === "failed";
  const length = session ? callClock(Date.now() - session.startedAt) : null;
  return (
    <SheetSurface>
      <View style={styles.centre}>
        <Text variant="display2" style={styles.centred}>
          {t(failed ? "mobile.phoneCall.failedTitle" : "mobile.phoneCall.endedTitle")}
        </Text>
        <Text variant="callout" tone="muted" style={styles.centred}>
          {failed
            ? t("mobile.phoneCall.failedText")
            : session?.end === "idle"
              ? t("mobile.phoneCall.endedIdle")
              : length
                ? t("mobile.phoneCall.endedLength", { time: length })
                : t("mobile.phoneCall.endedOther")}
        </Text>
        <Button variant="secondary" wide label={t("mobile.phoneCall.close")} onPress={() => goBack()} />
      </View>
    </SheetSurface>
  );
}

/** The call this phone is in: who is there, captions, "Still here?", and the controls. */
function Stage({ session, call }: { session: CallSession; call: CallView | undefined }) {
  const { t, i18n } = useTranslation();
  const { colors, shadows } = useTheme();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const dir = useDirectory();
  const calls = useCalls();
  const orgId = useOrgId();
  const toast = useToast();
  const meId = useMeId() ?? "";
  const place = useCallPlace(session.channelId);
  const [width, setWidth] = useState(0);
  const [tipFor, setTipFor] = useState<string | null>(null);
  const tiles = useMemo(() => tilesOf(call, session.members, meId), [call, session.members, meId]);
  const columns = columnsFor(tiles.length);
  const tileWidth = width > 0 ? Math.floor((width - SPACE[2] * (columns - 1)) / columns) : 0;
  const hasAgent = tiles.some((x) => x.kind === "agent");
  const captions = session.captions ? session.captionLines : [];
  const captionBox = useRef<ScrollViewInstance>(null);
  const captionsPinned = useRef(true);
  const captionsShown = captions.length > 0;
  // A caption box that just appeared (captions turned back on) opens on the newest line, whatever was scrolled before.
  useLayoutEffect(() => {
    if (captionsShown) captionsPinned.current = true;
  }, [captionsShown]);
  // The clock in the bar.
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  // A soft sound as "Still here?" comes up.
  useEffect(() => {
    if (session.idle === "prompt") playSound("attention");
  }, [session.idle]);

  const openChat = () => router.push(`/chat/${session.channelId}?end=1`);
  const invite = async () => {
    const inCall = agentsIn(call);
    const options = dir.agents
      .filter((a) => !a.former && !inCall.has(a.id))
      .map((a) => ({
        key: a.id,
        label: a.name,
        ...(a.role.trim() ? { sub: a.role.trim() } : {}),
        leading: { kind: "agent" as const, agentId: a.id },
      }));
    // As the web's dialog: a search over every list of agents, and no empty sheet when they are all here.
    if (options.length === 0) {
      toast({ title: t("call.inviteNone") });
      return;
    }
    const agentId = await pickOne({ title: t("mobile.phoneCall.inviteTitle"), options, search: true });
    if (!agentId) return;
    try {
      await calls.addAgent(orgId, session.callId, agentId);
    } catch (error) {
      toast({ title: errorText(t, error, i18n.language), icon: "x" });
    }
  };
  const more = async () => {
    markActive();
    const key = await pickOne({
      title: t("mobile.phoneCall.more"),
      options: [
        { key: "invite", label: t("mobile.phoneCall.inviteAgent"), leading: { kind: "icon", name: "agent" } },
        ...(hasAgent
          ? [
              {
                key: "captions",
                label: t(session.captions ? "mobile.phoneCall.captionsOff" : "mobile.phoneCall.captionsOn"),
                leading: { kind: "icon" as const, name: "captions" as const },
              },
            ]
          : []),
        { key: "chat", label: t("mobile.phoneCall.openChat"), leading: { kind: "icon", name: "message" } },
      ],
    });
    if (key === "invite") void invite();
    if (key === "captions") setCaptions(!session.captions);
    if (key === "chat") openChat();
  };
  const camera = async () => {
    const ok = await setCamera(!session.camera);
    if (ok === false) toast({ title: t("mobile.phoneCall.cameraBlocked"), icon: "x" });
  };
  const tipName = tipFor ? (dir.anyAgent(tipFor)?.name ?? "") : "";
  const backOn = new Intl.DateTimeFormat(i18n.language, { month: "long", day: "numeric", timeZone: "UTC" }).format(
    voiceBackOn(new Date()),
  );

  return (
    <SheetSurface>
      <View style={[styles.stage, { paddingBottom: insets.bottom + SPACE[4] }]} onTouchStart={markActive}>
        <View style={styles.head}>
          <IconButton icon="chev" label={t("mobile.phoneCall.minimize")} onPress={() => goBack()} />
          <View style={styles.title}>
            <Text variant="title" numberOfLines={1} style={styles.centred}>
              {place}
            </Text>
            <Text variant="footnote" tone="muted" style={styles.centred}>
              {session.status === "connecting"
                ? t("mobile.phoneCall.connecting")
                : session.status === "reconnecting"
                  ? t("mobile.phoneCall.reconnecting")
                  : session.status === "lost"
                    ? t("call.drop.lost")
                    : callClock(Date.now() - session.startedAt)}
            </Text>
          </View>
          <IconButton icon="message" label={t("mobile.phoneCall.openChat")} onPress={openChat} />
        </View>
        {session.status === "reconnecting" ? (
          <Notice icon="wifi">
            <Text variant="small" tone="ink2">
              <Text variant="small" style={styles.dropTitle}>
                {`${t("call.drop.title")} ${callClock(Date.now() - (session.droppedAt ?? Date.now()))}`}
              </Text>
              {`  ${t("call.drop.body")}`}
            </Text>
          </Notice>
        ) : session.status === "lost" ? (
          <Notice tone="danger" icon="wifi" action={{ label: t("call.problem.tryAgain"), onPress: reconnectCall }}>
            <Text variant="small" tone="ink2">
              <Text variant="small" style={styles.dropTitle}>
                {t("call.drop.lost")}
              </Text>
              {`  ${t("call.drop.lostBody")}`}
            </Text>
          </Notice>
        ) : null}
        {session.micBlocked ? (
          <Notice
            tone="danger"
            icon="micOff"
            action={{ label: t("mobile.phoneCall.openSettings"), onPress: () => void Linking.openSettings() }}
          >
            {t("mobile.phoneCall.micBlocked")}
          </Notice>
        ) : null}
        <ScrollView
          style={styles.grid}
          contentContainerStyle={styles.gridInner}
          onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}
          showsVerticalScrollIndicator={false}
        >
          {tileWidth > 0
            ? tiles.map((tile) => (
                <CallTile
                  key={tile.identity}
                  t={t}
                  tile={tile}
                  width={tileWidth}
                  face={session.faces[tile.identity]}
                  viewer={session.me}
                  still={reduced}
                  dropped={callDropOf(session.status)}
                  onCapped={setTipFor}
                />
              ))
            : null}
        </ScrollView>
        {captions.length > 0 ? (
          // About four lines, the newest at the bottom; it follows the newest unless the person scrolled up to read.
          <ScrollView
            ref={captionBox}
            style={[styles.captions, { backgroundColor: colors.raised }]}
            contentContainerStyle={styles.captionsInner}
            accessibilityLiveRegion="polite"
            scrollEventThrottle={100}
            onScroll={({ nativeEvent: e }) => {
              captionsPinned.current = nearBottom({
                scrollHeight: e.contentSize.height,
                scrollTop: e.contentOffset.y,
                clientHeight: e.layoutMeasurement.height,
              });
            }}
            onContentSizeChange={() => {
              if (captionsPinned.current) captionBox.current?.scrollToEnd({ animated: !reduced });
            }}
          >
            {captions.map((c) => {
              const who = identityOf(c.speaker);
              const name = !who
                ? ""
                : who.kind === "person" && who.id === meId
                  ? t("mobile.phoneCall.you")
                  : dir.nameOf({ type: who.kind, id: who.id });
              return (
                <View key={c.id} style={styles.captionLine}>
                  <Face who={who ? { type: who.kind, id: who.id } : null} size={CAPTION_FACE} live={false} />
                  <Text variant="subhead" style={styles.captionWords}>
                    <Text variant="subhead" style={styles.captionName}>
                      {name ? `${name}  ` : ""}
                    </Text>
                    {c.text}
                  </Text>
                </View>
              );
            })}
          </ScrollView>
        ) : null}
        {tipFor ? (
          <View style={[styles.card, { backgroundColor: colors.raised, boxShadow: shadows.e2 }]}>
            <Text variant="title">{t("mobile.phoneCall.capTitle", { name: tipName })}</Text>
            <Text variant="subhead" tone="muted">
              {t("mobile.phoneCall.capTip", { name: tipName, date: backOn })}
            </Text>
            <View style={styles.cardActions}>
              <Button variant="secondary" label={t("mobile.phoneCall.close")} onPress={() => setTipFor(null)} />
              <Button variant="primary" label={t("mobile.phoneCall.openChat")} onPress={openChat} />
            </View>
          </View>
        ) : session.idle === "prompt" ? (
          <View style={[styles.card, { backgroundColor: colors.raised, boxShadow: shadows.e2 }]}>
            <Text variant="title">{t("mobile.phoneCall.stillHereTitle")}</Text>
            <Text variant="subhead" tone="muted">
              {t("mobile.phoneCall.stillHereText")}
            </Text>
            <Button variant="primary" wide label={t("mobile.phoneCall.stay")} onPress={markActive} />
          </View>
        ) : null}
        <View style={styles.controls}>
          <RoundControl
            icon={session.mic ? "mic" : "micOff"}
            label={t(session.mic ? "mobile.phoneCall.mute" : "mobile.phoneCall.unmute")}
            on={!session.mic}
            disabled={session.micBlocked}
            onPress={() => void setMic(!session.mic)}
          />
          <RoundControl
            icon={session.camera ? "video" : "videoOff"}
            label={t(session.camera ? "mobile.phoneCall.cameraOff" : "mobile.phoneCall.cameraOn")}
            on={session.camera}
            onPress={() => void camera()}
          />
          <RoundControl
            icon="sound"
            label={t("mobile.phoneCall.speaker")}
            on={session.speaker}
            onPress={() => void setSpeaker(!session.speaker)}
          />
          <RoundControl icon="more" label={t("mobile.phoneCall.more")} onPress={() => void more()} />
          <RoundControl
            icon="callEnd"
            label={t("mobile.phoneCall.leave")}
            danger
            onPress={() => {
              void leaveCall("left");
              goBack();
            }}
          />
        </View>
      </View>
    </SheetSurface>
  );
}

const styles = StyleSheet.create({
  centre: { flex: 1, alignItems: "center", justifyContent: "center", gap: SPACE[4], padding: SPACE[6] },
  centred: { textAlign: "center" },
  ringFace: { width: RING_FACE, height: RING_FACE, marginVertical: SPACE[4] },
  ringOut: { ...StyleSheet.absoluteFill, borderWidth: 2, borderRadius: RING_FACE * 0.3 },
  ringOutAgent: { borderBottomLeftRadius: RING_FACE * 0.09 },
  ringActions: { flexDirection: "row", justifyContent: "space-around", paddingBottom: SPACE[8] },
  stage: { flex: 1, paddingHorizontal: SPACE[4], gap: SPACE[3] },
  head: { flexDirection: "row", alignItems: "center", gap: SPACE[2] },
  title: { flex: 1, minWidth: 0 },
  grid: { flex: 1 },
  gridInner: { flexDirection: "row", flexWrap: "wrap", gap: SPACE[2] },
  captions: { flexGrow: 0, maxHeight: SPACE[8] * 4, borderRadius: SPACE[3] },
  captionsInner: { padding: SPACE[3], gap: SPACE[2] },
  captionLine: { flexDirection: "row", alignItems: "flex-start", gap: SPACE[2] },
  captionWords: { flex: 1, minWidth: 0 },
  captionName: { fontWeight: weights.semibold },
  dropTitle: { fontWeight: weights.semibold },
  // Over the stage: the floating elevation, whose ring is its edge.
  card: { borderRadius: SPACE[4], padding: SPACE[4], gap: SPACE[2] },
  cardActions: { flexDirection: "row", justifyContent: "flex-end", gap: SPACE[2] },
  controls: { flexDirection: "row", justifyContent: "space-between" },
});
