import { type Message, useChannels, useMe, useMembers, useOverview, useSidebarView } from "@agenteschat/client";
import { namesText, whenAt } from "@agenteschat/client/lib/format";
import { agentActivitySince, dayPart, isNewDay, welcomeClock } from "@agenteschat/client/lib/welcome";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type GestureResponderEvent, StyleSheet, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { readValueSync, STORED, writeValueSync } from "@/lib/storage";
import { useOrg } from "@/providers/org";
import { WorkspaceSky } from "@/sky/Sky";
import {
  ACT_LINE,
  Button,
  FacePile,
  haptics,
  Icon,
  IconButton,
  insetPastFold,
  padPastFold,
  Text,
  useFoldRoom,
  useReducedMotion,
  useTheme,
} from "@/ui";
import { BUTTON_SIZES } from "@/ui/Button";
import { router } from "@/ui/navigation";
import { useOpenDm } from "../new/useOpenDm";
import { AgentFace, Face } from "../shared/Face";
import { useDirectory, useOrgId } from "../shared/hooks";
import { useSurface } from "../shared/parts";
import { requestComposerText } from "./composer-request";
import { arrivalOf } from "./logic";
import { DOCK_SIDE } from "./screen/constants";

const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);
/** How long after joining someone is still arriving (ADR 0090, as on the web). */
const ARRIVING_MS = 86_400_000;
/** Faces on a newcomer's welcome. */
const CREW = 3;
/** The agents the day's greeting shows by face and by name, as the web's; the rest are a count. */
const GREETING_FACES = 2;
/** The greeting's sky as the web's: bare card behind the title, the sky in from 38% of the width, whole from 86%. */
const GREETING_SKY_SIDE = [0.38, 0.86] as const;
/** A face on a fact's line, which the line's words and "Ler" centre on. */
const FACT_FACE = 24;
/** A fact's line of words (the small text's): its first one centres on "Ler". */
const FACT_LINE = 20;
const NO_PINS: string[] = [];
/** A swipe this far toward where it came from, or a flick that way, puts it away. */
const DISMISS = 36;
const FLICK = 500;

type Visits = Record<string, number>;

function readVisits(): Visits {
  try {
    const raw = JSON.parse(readValueSync(STORED.channelVisits) ?? "{}") as unknown;
    return raw && typeof raw === "object" ? (raw as Visits) : {};
  } catch {
    return {};
  }
}

/**
 * One greeting per workspace per app run, as on the web: the first channel opened on a new day claims it (never on
 * the very first visit: onboarding greets then). Opening a workspace marks the visit.
 */
const greetings = new Map<string, { last: number | null; show: boolean; channelId?: string; closed?: boolean }>();
function claimGreeting(orgId: string, channelId: string) {
  let g = greetings.get(orgId);
  if (!g) {
    const visits = readVisits();
    const at = visits[orgId];
    const last = typeof at === "number" && Number.isFinite(at) ? at : null;
    g = { last, show: isNewDay(last) };
    greetings.set(orgId, g);
    writeValueSync(STORED.channelVisits, JSON.stringify({ ...visits, [orgId]: Date.now() }));
  }
  if (g.show && !g.channelId) g.channelId = channelId;
  return g;
}

const closedArrivals = (): string[] => {
  try {
    const raw = JSON.parse(readValueSync(STORED.arrivalClosed) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

const firstNameOf = (name: string) => name.trim().split(/\s+/)[0] || name;

/**
 * A channel greeting you, as the web's. Under the bar (`place` "bar", ADR 0090), a newcomer's first #general welcomes
 * them to the workspace, says the channels they're in besides it (an invitation's, ADR 0184), shows its agents first
 * (the ones pinned for them first) and a few people, and offers saying hi here, talking to the first agent and meeting
 * the team: a card on the workspace's sky that drops in once, and a swipe up or × puts it away (where it came from).
 * On the composer (`place` "dock"), the first channel of a new day says "Boa tarde, Ana." and, each with its way there,
 * what its agents left since your last visit ("Ler" goes to the first of those messages) and the requests waiting for
 * you ("Ver", the inbox's): a card that rises from above the box, and the keyboard when it is up, with the sky in its
 * head; a swipe down or × puts it back, and it also goes by itself a while after the person's first touch elsewhere,
 * never under their finger. Each place draws only its own.
 */
export function ChannelWelcome({
  place,
  channelId,
  channelName,
  messages,
  top = 0,
  touched,
  onRead,
  onShown,
}: {
  place: "bar" | "dock";
  channelId: string;
  channelName: string;
  messages: Message[] | undefined;
  /** Under the bar: where it sits, under the floating bar. */
  top?: number;
  /** The person touched the conversation, the box or the bar since it opened. */
  touched: boolean;
  /** "Ler": goes to a message of this conversation, found among its rows or read from the server around it. */
  onRead?: (messageId: string) => void;
  /** Told as it comes onto the screen and once it is gone: most channels have none, and it alone knows. */
  onShown?: (shown: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const { org } = useOrg();
  const me = useMe().data;
  const dir = useDirectory();
  const overview = useOverview(orgId);
  // The agents an invitation pinned for them (ADR 0184), in its order.
  const pinned = useSidebarView(orgId).pins?.agents ?? NO_PINS;
  const openDm = useOpenDm();
  const members = useMembers(orgId).data ?? [];
  const channels = useChannels(orgId).data ?? [];
  const reduced = useReducedMotion();
  const { colors } = useTheme();
  const surface = useSurface("e2");
  const dock = place === "dock";
  const [greeting] = useState(() => claimGreeting(orgId, channelId));
  const meId = me?.user.id ?? "";
  const joinedAt = dir.memberById.get(meId)?.joinedAt;
  const closedKey = `${meId}:${orgId}`;
  const [arrivalClosed, setArrivalClosed] = useState(() => closedArrivals().includes(closedKey));
  const arriving =
    channelName === "general" &&
    org?.role !== "owner" &&
    !!joinedAt &&
    Date.now() - new Date(joinedAt).getTime() < ARRIVING_MS &&
    !arrivalClosed;
  const [closed, setClosed] = useState(greeting.closed ?? false);
  const greets = !arriving && greeting.show && greeting.channelId === channelId && !closed && greeting.last !== null;
  const shows = Boolean(me) && (dock ? greets && messages !== undefined : arriving);
  useLayoutEffect(() => {
    if (!shows || !onShown) return;
    onShown(true);
    return () => onShown(false);
  }, [shows, onShown]);

  // Under the bar it drops in from above it; on the composer it rises from the box.
  const y = useSharedValue(reduced ? 0 : dock ? 16 : -12);
  const shown = useSharedValue(0);
  useEffect(() => {
    if (!shows) return;
    shown.set(withTiming(1, { duration: reduced ? 200 : 280, easing: EASE_OUT }));
    if (!reduced) y.set(withTiming(0, { duration: 280, easing: EASE_OUT }));
  }, [shows, reduced, shown, y]);

  const close = () => {
    if (arriving) {
      writeValueSync(STORED.arrivalClosed, JSON.stringify([...closedArrivals(), closedKey]));
      setArrivalClosed(true);
    } else {
      greeting.closed = true;
      setClosed(true);
    }
  };
  // The day's greeting goes by itself on the clock the web's shares (`welcomeClock`), from the person's first touch
  // elsewhere (a newcomer's welcome stays): a finger on it holds it, and it goes 2 s after the finger lifts.
  const held = useRef(false);
  const clock = useRef<ReturnType<typeof welcomeClock> | null>(null);
  // Leaves the way it came (up past the bar, down into the box); gone from the tree once it's out. A tap or a swipe is
  // felt; going by itself isn't.
  const putAway = (felt = true) => {
    if (felt) haptics.light();
    shown.set(withTiming(0, { duration: 180, easing: EASE_OUT }));
    if (!reduced) y.set(withTiming(dock ? 24 : -24, { duration: 180, easing: EASE_OUT }));
    setTimeout(close, 190);
  };
  const away = useRef(putAway);
  away.current = putAway;
  const autoCloses = Boolean(me) && greets && messages !== undefined && touched;
  useEffect(() => {
    // The greeting's own, on the composer: the bar's place never draws it.
    if (!autoCloses || !dock) return;
    const run = welcomeClock(
      () => away.current(false),
      () => held.current,
    );
    clock.current = run;
    run.used();
    return () => {
      run.stop();
      clock.current = null;
      // Leaving the channel once its clock runs counts as closed.
      if (run.running()) greeting.closed = true;
    };
  }, [autoCloses, dock, greeting]);
  const lift = () => {
    held.current = false;
    clock.current?.left();
  };
  // The way it came: up under the bar, down on the composer.
  const way = dock ? 1 : -1;
  const pan = usePanGesture({
    // That way only: [start, end] offsets, activating 8 past one end; a move the other way or sideways first is not
    // this.
    activeOffsetY: dock ? [-1e6, 8] : [-8, 1e6],
    failOffsetX: [-12, 12],
    onUpdate: (e) => {
      "worklet";
      const ty = e.translationY;
      // That way follows the finger; the other resists (rubber band), there is nowhere to go.
      y.set(ty * way > 0 ? ty : ty * 0.2);
    },
    onDeactivate: (e) => {
      "worklet";
      if (e.translationY * way > DISMISS || e.velocityY * way > FLICK) scheduleOnRN(putAway, true);
      else y.set(withSpring(0, { duration: 300, dampingRatio: 0.8, velocity: e.velocityY }));
    },
  });
  const style = useAnimatedStyle(() => ({ opacity: shown.get(), transform: [{ translateY: y.get() }] }));
  // Over a whole window folded like a book (ADR 0212), the card and its buttons drop into the half past the fold, as
  // what comes and goes does; in a pane it stays where it is.
  const room = useFoldRoom();

  if (!shows || !me) return null;

  const name = firstNameOf(me.user.name);
  // Its own touches are reading it, not using the conversation under it; a finger on it holds it.
  const hold = (e: GestureResponderEvent) => {
    e.stopPropagation();
    held.current = true;
  };
  if (dock) {
    const since = greeting.last ?? Date.now();
    const activity = agentActivitySince(messages ?? [], since);
    const crew = activity.agentIds.slice(0, GREETING_FACES);
    const more = activity.agentIds.length - crew.length;
    // The first two by name and face, the rest a count ("Atlas, Ada e mais 2", two faces and "+2").
    const names = namesText(
      t,
      crew.map((id) => dir.agentById.get(id)?.name ?? t("channel.unknownAgent")),
      GREETING_FACES,
      activity.agentIds.length,
    );
    const waiting = overview.data?.approvalsWaitingForMe ?? 0;
    const title = t(`sky.welcome.${dayPart(new Date().getHours())}`, { name });
    const when = t("sky.welcome.lastVisit", { when: whenAt(t, i18n.language, new Date(since).toISOString()) });
    const did =
      activity.count === 0
        ? t("sky.welcome.quiet")
        : activity.agentIds.length === 1
          ? t("sky.welcome.activityOne", { names, count: activity.count })
          : t("sky.welcome.activityMany", { names, count: activity.count });
    const firstId = activity.firstId;
    const read =
      firstId && onRead
        ? () => {
            putAway();
            onRead(firstId);
          }
        : undefined;
    const seeWaiting = () => {
      putAway();
      router.push({ pathname: "/activity", params: { filter: "waiting" } });
    };
    return (
      <GestureDetector gesture={pan}>
        <Animated.View
          style={[styles.onBox, room && padPastFold(room, DOCK_SIDE), style]}
          onTouchStart={hold}
          onTouchEnd={lift}
          onTouchCancel={lift}
        >
          <View style={[styles.card, styles.greeting, surface]}>
            <WorkspaceSky fade={0.3} fadeLeft={GREETING_SKY_SIDE} style={styles.sky} />
            <View style={[styles.head, styles.greetingHead]}>
              <View style={styles.grow}>
                <Text variant="title" numberOfLines={2}>
                  {title}
                </Text>
                <Text variant="footnote" tone="muted" numberOfLines={1}>
                  {when}
                </Text>
              </View>
              <IconButton icon="x" plate small label={t("sky.welcome.dismiss")} onPress={() => putAway()} />
            </View>
            {/* The faces or the glyph lead each fact, outside its words and their way there: "Ler" that wraps goes
                under the words, from their edge. */}
            <View style={styles.fact}>
              <View style={styles.factLead}>
                {crew.length > 0 ? (
                  <FacePile size={FACT_FACE} ground={colors.raised} more={more}>
                    {crew.map((id) => (
                      <AgentFace key={id} agentId={id} size={FACT_FACE} framed />
                    ))}
                  </FacePile>
                ) : (
                  <View style={[styles.glyph, { backgroundColor: colors.tonal }]}>
                    <Icon name="message" size={16} color={colors.muted} />
                  </View>
                )}
              </View>
              <View style={[ACT_LINE.row, styles.factLine]}>
                <Text variant="subhead" style={[ACT_LINE.text, styles.factWords]}>
                  {did}
                </Text>
                {read ? <Button variant="text" size="sm" label={t("sky.welcome.read")} onPress={read} /> : null}
              </View>
            </View>
            {waiting > 0 ? (
              <View style={styles.fact}>
                <View style={styles.factLead}>
                  <View style={[styles.glyph, { backgroundColor: colors.tonal }]}>
                    <Icon name="checkc" size={16} color={colors.muted} />
                  </View>
                </View>
                <View style={[ACT_LINE.row, styles.factLine]}>
                  <Text variant="subhead" style={[ACT_LINE.text, styles.factWords]}>
                    {t("sky.welcome.approvals", { count: waiting })}
                  </Text>
                  <Button variant="text" size="sm" label={t("sky.welcome.see")} onPress={seeWaiting} />
                </View>
              </View>
            ) : null}
          </View>
        </Animated.View>
      </GestureDetector>
    );
  }
  const arrival = arrivalOf({ agents: dir.agents, pinned, people: members, meId, channels });
  const title = t("members.arrival.title", { org: org?.name ?? "", name });
  const lead = arrival.alsoIn.length
    ? t("members.arrival.alsoIn", { channels: namesText(t, arrival.alsoIn, 3) })
    : t("members.arrival.lead", { channel: channelName });
  const crew = arrival.agents.slice(0, CREW);
  const people = arrival.people;
  const host = arrival.host;

  return (
    <GestureDetector gesture={pan}>
      <Animated.View
        style={[styles.at, { top }, room && insetPastFold(room, 16), style]}
        accessibilityRole="summary"
        accessibilityLabel={[title, lead].join(". ")}
        onTouchStart={hold}
        onTouchEnd={lift}
        onTouchCancel={lift}
      >
        <View style={[styles.card, surface]}>
          <WorkspaceSky style={StyleSheet.absoluteFill} />
          <View style={styles.head}>
            <View style={styles.grow}>
              <Text variant="title" numberOfLines={2}>
                {title}
              </Text>
            </View>
            <IconButton icon="x" label={t("sky.welcome.dismiss")} onPress={() => putAway()} />
          </View>
          <Text variant="subhead" tone="ink2" numberOfLines={3} style={styles.lead}>
            {lead}
          </Text>
          {crew.length + people.length > 0 ? (
            <View style={styles.crew} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
              {crew.map((id) => (
                <AgentFace key={id} agentId={id} size={36} framed />
              ))}
              {people.map((id) => (
                <Face key={id} who={{ type: "person", id }} size={36} live={false} />
              ))}
            </View>
          ) : null}
          {
            // The first things to do, each as wide as the card: say hi here, talk to the first agent, meet the team.
            <View style={styles.acts}>
              <Button
                variant="primary"
                wide
                label={t("members.arrival.sayHi", { channel: channelName })}
                onPress={() => {
                  requestComposerText(channelId, "");
                  putAway();
                }}
              />
              {host ? (
                <Button
                  variant="ghost"
                  wide
                  label={t("members.arrival.talkTo", { name: dir.agentById.get(host)?.name ?? "" })}
                  // Opens the conversation and nothing more: it comes in with the keyboard down, as from New.
                  onPress={() => void openDm({ agentId: host })}
                />
              ) : null}
              <Button variant="ghost" wide label={t("members.arrival.team")} onPress={() => router.push("/team")} />
            </View>
          }
        </View>
      </Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  // On the 16 margin, under the bar, over the conversation.
  at: { position: "absolute", left: 16, right: 16, zIndex: 20 },
  // On the composer, in its dock: as wide as the box, 8 over it.
  onBox: { paddingHorizontal: DOCK_SIDE, paddingBottom: 8 },
  // The app's card (radius 20, raised, the lit top), the sky inside it.
  card: { borderRadius: 20, overflow: "hidden", padding: 16, gap: 8 },
  // The facts are rows, each 8 in from the card's sides as the web's: the head keeps the card's 16.
  greeting: { paddingHorizontal: 8, paddingBottom: 8, gap: 0 },
  greetingHead: { paddingHorizontal: 8, paddingBottom: 8 },
  // In the head, fading into the card before the facts.
  sky: { position: "absolute", top: 0, left: 0, right: 0, height: 96 },
  // The close sits on the title's first line (never centered beside two lines).
  head: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  grow: { flex: 1, minWidth: 0, gap: 2 },
  lead: { marginTop: -2 },
  crew: { flexDirection: "row", gap: 8, marginTop: 4 },
  acts: { gap: 8, marginTop: 8 },
  // A fact and its way there: the words beside "Ler" while they fit on one line, else "Ler" under them.
  // A row 40 tall, as the web's: the small button's 32 and 4 above and under it.
  fact: { flexDirection: "row", alignItems: "flex-start", gap: 8, paddingHorizontal: 8, paddingVertical: 4 },
  // The faces or the glyph, and the words' first line, on the small button's middle.
  factLead: { height: BUTTON_SIZES.sm.height, justifyContent: "center" },
  factLine: { flex: 1, minWidth: 0, columnGap: 16, rowGap: 0 },
  factWords: { paddingTop: (BUTTON_SIZES.sm.height - FACT_LINE) / 2 },
  glyph: {
    width: FACT_FACE,
    height: FACT_FACE,
    borderRadius: FACT_FACE / 2,
    alignItems: "center",
    justifyContent: "center",
  },
});
