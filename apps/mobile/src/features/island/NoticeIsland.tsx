import type { AppNotification } from "@agenteschat/client";
import { useChannels, useNotificationAction, useNotificationReply } from "@agenteschat/client";
import { type IslandItem, islandChannel, islandLead, noticeLine } from "@agenteschat/client/lib/island";
import { mediaWord } from "@agenteschat/client/lib/media";
import { quickReply, waitingCardOf } from "@agenteschat/client/lib/notifications";
import { actionTone, bodyTones } from "@agenteschat/ui/agent/engine";
import { LinearGradient } from "expo-linear-gradient";
import { usePathname } from "expo-router";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import {
  AccessibilityInfo,
  type LayoutChangeEvent,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useKeyboardState } from "react-native-keyboard-controller";
import Animated, {
  FadeIn,
  FadeOut,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { setIslandOrg } from "@/lib/push";
import { useAppActive } from "@/lib/useAppActive";
import { useOrg } from "@/providers/org";
import { useRealtime } from "@/providers/realtime";
import {
  Button,
  CHROME_MAX_SCALE,
  Glass,
  haptics,
  Icon,
  IconButton,
  LineIcon,
  Locked,
  MEDIA_ROW,
  PressScale,
  RowPressable,
  Text,
  TOUCH,
  useFoldRoom,
  useTheme,
} from "@/ui";
import { router } from "@/ui/navigation";
import { withAlpha } from "@/ui/palette";
import { os } from "@/ui/Text";
import { useNoticeTitle } from "../activity/noticeTitle";
import { useCallBarRoom } from "../calls/bar";
import { useRowDirectory } from "../chat/row-data";
import { isDashboardNotice } from "../dashboards/logic";
import { notificationHref, notificationWebPath } from "../links/logic";
import { openWebPath } from "../links/open-web";
import { Face } from "../shared/Face";
import { useOrgId } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { TextArea } from "../shared/TextArea";
import { island } from "./island";
import { CAMERA, type IslandShape, islandSize, islandTop, PILL_HEIGHT } from "./logic";

/** From this top inset an iPhone has the camera's island (14 Pro and later); below it, a notch or nothing. */
const CAMERA_INSET = 59;
/** The face on the small island, beside the camera. */
const SMALL_FACE = 27;
const NOTICE_FACE = 40;
/** Open: until its height is measured. */
const OPEN_GUESS = 260;
const TICK_MS = 250;
/** Swiped up this far, or flicked up this fast (points per second), it's put away. */
const PUT_AWAY = -24;
const FLICK_AWAY = -600;
/** "Enviado" stays this long before the notice leaves. */
const SENT_MS = 1400;
const OPEN_MAX = 3;
const ISLAND_SPRING = { duration: 350, dampingRatio: 0.9 };
const CONTENT_IN = FadeIn.delay(60).duration(160);
const OVERLAY_OUT = FadeOut.duration(120);

/** Pulled past its edge, the island follows less the further it goes (a boundary that resists, not a wall). */
function rubberband(overshoot: number, dimension: number, constant = 0.55) {
  "worklet";
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
}

/**
 * In-app notifications (ADR 0071 §9) start with a single line over the top of the conversation.
 * A tap reveals the message and actions, a swipe up puts them away. Pending requests leave a small reminder.
 */
export function NoticeIsland() {
  const { t } = useTranslation();
  const { reducedMotion } = useTheme();
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: screenHeight } = useWindowDimensions();
  const foldRoom = useFoldRoom();
  const { status } = useRealtime();
  const orgId = useOrgId();
  const snap = useSyncExternalStore(island.subscribe, island.get, island.get);
  const [open, setOpen] = useState(false);
  const [openHeight, setOpenHeight] = useState(OPEN_GUESS);
  // The system's keyboard draws over the app: with it up (a reply being typed), the open island ends above it.
  const keyboardHeight = useKeyboardState((state) => (state.isVisible ? state.height : 0));
  // Where the row whose reply is being typed ends, in the open island's list: it is kept in sight over the keyboard.
  const [replyEnd, setReplyEnd] = useState<number | null>(null);
  const list = useRef<ScrollViewInstance>(null);

  // Up with the socket live: the system's banner stays away (nothing shows twice).
  useEffect(() => {
    setIslandOrg(status === "open" ? orgId : null);
    return () => setIslandOrg(null);
  }, [status, orgId]);

  // Time runs out only for a notice still in its time (a shrunk one waits without it), and only with the app in front.
  const counting = snap.items.some((i) => !i.small);
  const inFront = useAppActive();
  useEffect(() => {
    if (!counting || !inFront) return;
    const timer = setInterval(() => island.tick(TICK_MS), TICK_MS);
    return () => clearInterval(timer);
  }, [counting, inFront]);
  useEffect(() => {
    island.pause("open", open);
    return () => island.pause("open", false);
  }, [open]);

  const { lead, small, others } = islandLead(snap.items, usePathname().startsWith("/call/"));
  const none = lead === null;
  useEffect(() => {
    if (none) setOpen(false);
  }, [none]);

  // A new arrival: a firm tap, felt in a pocket too (the light one passed unnoticed).
  const seen = useRef(snap.seq);
  useEffect(() => {
    if (snap.seq === seen.current) return;
    seen.current = snap.seq;
    if (snap.items.length) haptics.medium();
  }, [snap.seq, snap.items.length]);

  // Never on the call's own buttons, nor on its green beside the camera: with a call on, all of it is under its bar.
  const call = useCallBarRoom();
  const camera = os === "ios" && insets.top >= CAMERA_INSET && call === 0;
  // A folded phone keeps the whole overlay on one side of the hinge (ADR 0212). Only a waiting reminder
  // shares a line with the camera. The preview and actions always start below the safe area.
  const room = camera ? null : foldRoom;
  const width = windowWidth - (room ? room.left + room.right : 0);
  const shape: IslandShape = open ? "open" : small ? "small" : "pill";
  const top = islandTop(shape, insets.top + call, camera, os);
  // Open, it stops above the bottom edge, or above the keyboard while one is up, and scrolls inside: long choices and
  // a reply's field never run off the screen or under the keys.
  const openMax = screenHeight - top - (keyboardHeight > 0 ? keyboardHeight + 12 : insets.bottom + 16);
  // Only while open: the last open height outlives it, and a closed pill must keep its swipe away.
  const scrolls = shape === "open" && openHeight > openMax;
  const size = islandSize(shape, { width, camera, openHeight, openMax, touch: TOUCH });
  // The island made shorter for the keyboard: the reply being typed scrolls into what is left of it.
  useEffect(() => {
    if (!scrolls || replyEnd === null || keyboardHeight === 0) return;
    list.current?.scrollTo({ y: Math.max(0, replyEnd - size.h), animated: !reducedMotion });
  }, [scrolls, replyEnd, keyboardHeight, size.h, reducedMotion]);
  // Only the height changes. The text keeps the same measure for the entire transition.
  const h = useSharedValue(size.h);
  const drag = useSharedValue(0);
  useEffect(() => {
    h.value = reducedMotion || shape !== "open" ? size.h : withSpring(size.h, ISLAND_SPRING);
  }, [shape, size.h, reducedMotion, h]);

  // Swiped up: what isn't waiting leaves, what is shrinks beside the camera. The island is the finger while it is
  // down (up freely; pulled down it resists, it lives at the top), and lets go on distance or on a flick, the spring
  // home seeded with the finger's speed.
  const putAway = useCallback(() => {
    setOpen(false);
    island.putAway();
  }, []);
  const pan = useMemo(
    () =>
      Gesture.Pan()
        // Scrolling, a swipe moves the list; the backdrop still closes it.
        .enabled(!scrolls)
        .activeOffsetY([-8, 8])
        .onChange((e) => {
          const next = drag.value + e.changeY;
          drag.value = next <= 0 ? next : rubberband(next, PILL_HEIGHT);
        })
        .onEnd((e) => {
          if (drag.value < PUT_AWAY || e.velocityY < FLICK_AWAY) scheduleOnRN(putAway);
          drag.value = withSpring(0, { duration: 400, dampingRatio: 0.8, velocity: e.velocityY });
        }),
    [drag, putAway, scrolls],
  );

  const frame = useAnimatedStyle(() => ({ transform: [{ translateY: drag.value }] }));
  const reveal = useAnimatedStyle(() => ({ height: h.value }));
  if (!lead) return null;
  const all = (
    <Button
      size="sm"
      variant="text"
      muted
      label={t("island.all")}
      onPress={() => {
        setOpen(false);
        router.push("/activity");
      }}
    />
  );

  return (
    <>
      {open ? (
        <PressScale
          to={1}
          haptic={false}
          ripple={{ color: "transparent" }}
          style={StyleSheet.absoluteFill}
          onPress={() => setOpen(false)}
          accessibilityLabel={t("common.close")}
          accessibilityRole="button"
        />
      ) : null}
      <Animated.View
        pointerEvents="box-none"
        exiting={reducedMotion ? undefined : OVERLAY_OUT}
        style={[styles.place, { top }, room && { left: room.left, right: room.right }]}
      >
        <GestureDetector gesture={pan}>
          <Animated.View style={[styles.frame, { width: size.w, height: size.h }, frame]}>
            {shape === "small" ? (
              <ReminderBackdrop camera={camera} width={width} />
            ) : (
              <NoticeBackdrop n={lead.n} width={width} top={call ? top - insets.top - call : top} height={h} />
            )}
            <Animated.View style={[styles.content, reveal]}>
              <Animated.View
                key={shape}
                entering={reducedMotion ? undefined : CONTENT_IN}
                style={{ width: size.w, height: size.h }}
              >
                {shape === "open" ? (
                  <ScrollView
                    scrollEnabled={scrolls}
                    ref={list}
                    bounces={false}
                    showsVerticalScrollIndicator={scrolls}
                    // A reply's send takes the first tap, with the keyboard up.
                    keyboardShouldPersistTaps="handled"
                  >
                    <View
                      style={{ width: size.w }}
                      onLayout={(e: LayoutChangeEvent) => {
                        setOpenHeight(Math.ceil(e.nativeEvent.layout.height));
                      }}
                    >
                      {snap.items.slice(0, OPEN_MAX).map((i) => (
                        <IslandRow
                          key={i.n.id}
                          n={i.n}
                          onDismiss={() => {
                            island.dismiss(i.n.id);
                            if (i.n.waiting && !i.small) setOpen(false);
                          }}
                          onOpened={() => setOpen(false)}
                          onReplying={setReplyEnd}
                        />
                      ))}
                      {snap.items.length > 1 ? <View style={styles.all}>{all}</View> : null}
                    </View>
                  </ScrollView>
                ) : shape === "small" ? (
                  <SmallIsland item={lead} others={others} camera={camera} onPress={() => setOpen(true)} />
                ) : (
                  <Pill item={lead} others={others} onPress={() => setOpen(true)} onOpened={() => setOpen(false)} />
                )}
              </Animated.View>
            </Animated.View>
          </Animated.View>
        </GestureDetector>
      </Animated.View>
    </>
  );
}

function useAgentColor(n: AppNotification) {
  const dir = useRowDirectory();
  const actor = n.actors[0];
  return actor?.type === "agent" ? agentLook(dir.anyAgent(actor.id)).color : undefined;
}

/**
 * The glass reaches the top edge, or the call's bar, `top` over it, and fades back into the conversation, beyond the
 * touch area.
 */
function NoticeBackdrop({
  n,
  width,
  top,
  height,
}: {
  n: AppNotification;
  width: number;
  top: number;
  height: SharedValue<number>;
}) {
  const color = useAgentColor(n);
  const { colors } = useTheme();
  const base = colors.glassSolid;
  const tint = color ? (bodyTones(color)[2] ?? base) : base;
  const veil = useAnimatedStyle(() => ({ height: top + height.value }));
  return (
    <Animated.View pointerEvents="none" style={[styles.veil, { width, top: -top }, veil]}>
      <Glass style={StyleSheet.absoluteFill} />
      <LinearGradient colors={[withAlpha(tint, 0.16), base]} style={StyleSheet.absoluteFill} />
      <LinearGradient colors={[base, withAlpha(base, 0.58), withAlpha(base, 0)]} style={styles.tail} />
    </Animated.View>
  );
}

/** Extend the toolbar's colour into the reminder and fade it into the conversation below. */
function ReminderBackdrop({ camera, width }: { camera: boolean; width: number }) {
  const { colors } = useTheme();
  if (camera) return null;
  return (
    <LinearGradient
      pointerEvents="none"
      colors={[colors.chrome, colors.glassSolid, withAlpha(colors.glassSolid, 0)]}
      locations={[0, 0.6, 1]}
      style={[styles.reminder, { width }]}
    />
  );
}

/** Who did what, with emphasis on the names. */
function Title({ n }: { n: AppNotification }) {
  const { parts, names } = useNoticeTitle(n);
  return (
    <Text variant="subhead" tone="muted">
      {parts.map((part, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one fixed sentence
        <Fragment key={i}>
          {i > 0 ? (
            <Text variant="callout" style={styles.names}>
              {names}
            </Text>
          ) : null}
          {part}
        </Fragment>
      ))}
    </Text>
  );
}

const useLine = (n: AppNotification) => {
  const { t } = useTranslation();
  // What the right hand found is its headline: nothing under it says it again.
  return n.kind === "team_watch" || n.kind === "budget_paused" ? "" : noticeLine(n, (kind) => mediaWord(t, kind));
};

/** Closed: the face, who did what and the line; how many more; "Ver" (where it happened) at its end. */
function Pill({
  item,
  others,
  onPress,
  onOpened,
}: {
  item: IslandItem;
  others: number;
  onPress: () => void;
  onOpened: () => void;
}) {
  const { t } = useTranslation();
  const { title } = useNoticeTitle(item.n);
  const { colors } = useTheme();
  const line = useLine(item.n);
  const opener = useOpenNotice(item.n, onOpened);
  // Said aloud as it arrives (VoiceOver, TalkBack).
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility([title, line].filter(Boolean).join(". "));
  }, [title, line]);
  return (
    <View style={styles.bar}>
      <RowPressable
        onPress={onPress}
        style={styles.summary}
        accessibilityRole="button"
        accessibilityLabel={[title, line].filter(Boolean).join(", ")}
        accessibilityHint={t("island.expand")}
      >
        <IslandFace n={item.n} size={MEDIA_ROW.card.face} />
        <Text variant="subhead" numberOfLines={1} style={styles.grow} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
          <Title n={item.n} />
          {line ? <Text variant="subhead" tone="ink2">{` · ${line}`}</Text> : null}
        </Text>
        {others > 0 ? (
          <View style={[styles.count, { backgroundColor: colors.chip }]}>
            <Text variant="caption" tone="ink2" style={styles.countText}>
              +{others}
            </Text>
          </View>
        ) : null}
      </RowPressable>
      {opener.canOpen ? (
        <View style={styles.see}>
          <Button variant="ghost" size="sm" label={t("island.see")} onPress={opener.open} />
        </View>
      ) : null}
    </View>
  );
}

/** Where a notice happened: whether the app can open it, and opening it there (read, and off the island). */
function useOpenNotice(n: AppNotification, onOpened: () => void) {
  const orgId = useOrgId();
  const act = useNotificationAction(orgId);
  const href = notificationHref(n);
  const web = href ? null : notificationWebPath(n, orgId);
  const open = () => {
    if (!n.readAt) act.mutate({ type: "read", item: n, read: true });
    island.settle(n.id);
    onOpened();
    // An approval opens in its sheet (held to approve there); the rest, where it happened.
    if (href) router.push(href);
    else if (web) openWebPath(web);
  };
  return { canOpen: Boolean(href || web), open };
}

/** Only requests waiting on me are left: the face beside the camera and what it asks of me. */
function SmallIsland({
  item,
  others,
  camera,
  onPress,
}: {
  item: IslandItem;
  others: number;
  camera: boolean;
  onPress: () => void;
}) {
  const { t } = useTranslation();
  const { title } = useNoticeTitle(item.n);
  // A widget's alert or an agent asking to publish a dashboard (ADR 0135) is opened, never answered here.
  const ask = item.n.waiting && !isDashboardNotice(item.n.kind) ? waitingCardOf(item.n).action : "open";
  const label = ask === "review" ? t("island.review") : ask === "answer" ? t("island.reply") : t("island.open");
  return (
    <RowPressable
      onPress={onPress}
      style={[styles.small, camera ? styles.smallSplit : styles.smallTogether]}
      accessibilityRole="button"
      accessibilityLabel={[title, label, others > 0 && `+${others}`].filter(Boolean).join(", ")}
      accessibilityHint={t("island.expand")}
    >
      <IslandFace n={item.n} size={SMALL_FACE} round />
      {camera ? (
        others > 0 ? (
          <Text variant="footnote" tone="ink">
            +{others}
          </Text>
        ) : (
          <Icon name={ask === "answer" ? "reply" : "right"} />
        )
      ) : (
        <Text variant="footnote" tone="ink" numberOfLines={1} style={styles.smallLabel}>
          {others > 0 ? `${label} +${others}` : label}
        </Text>
      )}
    </RowPressable>
  );
}

/** The open row gives the preview, choices and reply field the full overlay width. */
function IslandRow({
  n,
  onDismiss,
  onOpened,
  onReplying,
}: {
  n: AppNotification;
  onDismiss: () => void;
  onOpened: () => void;
  /** Its reply is being typed: where the row ends in the open island's list (null once it isn't). */
  onReplying: (end: number | null) => void;
}) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const act = useNotificationAction(orgId);
  const reply = useNotificationReply(orgId);
  const { colors, scheme } = useTheme();
  const line = useLine(n);
  const color = useAgentColor(n);
  const tint = color && actionTone(color);
  const channel = islandChannel(n, useChannels(orgId).data);
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    island.pause(`typing:${n.id}`, typing);
    return () => island.pause(`typing:${n.id}`, false);
  }, [typing, n.id]);

  // Where this row ends in the island's list, told while its reply is being typed (the island keeps it in sight).
  const [end, setEnd] = useState<number | null>(null);
  useEffect(() => {
    if (!typing) return;
    onReplying(end);
    return () => onReplying(null);
  }, [typing, end, onReplying]);

  const { target, suggestions, readOnly } = quickReply(n, Boolean(useOrg().org?.deletion));
  const waiting = n.waiting ? waitingCardOf(n) : null;
  const { canOpen, open } = useOpenNotice(n, onOpened);

  const read = () => {
    if (!n.readAt) act.mutate({ type: "read", item: n, read: true });
  };
  const answer = (text: string, choice = false) => {
    if (reply.isPending || !target || !text.trim()) return;
    setFailed(false);
    reply.mutate(
      { target, text: text.trim(), choice },
      {
        onSuccess: () => {
          read();
          setTyping(false);
          haptics.success();
          setDone(choice ? t("island.answered", { choice: text.trim() }) : t("island.sent"));
          setTimeout(() => island.settle(n.id), SENT_MS);
        },
        onError: () => {
          haptics.error();
          setFailed(true);
        },
      },
    );
  };
  const primary = waiting && (waiting.action !== "answer" || isDashboardNotice(n.kind)) && canOpen;

  return (
    <View
      style={styles.row}
      onLayout={(e: LayoutChangeEvent) => setEnd(e.nativeEvent.layout.y + e.nativeEvent.layout.height)}
    >
      <View style={styles.head}>
        <IslandFace n={n} size={NOTICE_FACE} />
        <View style={styles.grow}>
          <Title n={n} />
          {channel && (
            <View style={styles.channel}>
              <LineIcon
                name={channel.visibility === "private" ? "lock" : "hash"}
                size={14}
                color={colors.muted}
                variant="footnote"
              />
              <Text variant="footnote" tone="muted" style={styles.grow}>
                {channel.name}
              </Text>
            </View>
          )}
        </View>
        <View style={styles.end}>
          {suggestions.length > 0 && canOpen && !typing && !done ? (
            <IconButton small icon="expand" label={t("island.open")} disabled={reply.isPending} onPress={open} />
          ) : null}
          <IconButton small icon="x" label={t("island.dismiss")} onPress={onDismiss} />
        </View>
      </View>
      {line ? (
        <Text variant="callout" numberOfLines={canOpen && !waiting ? 4 : undefined}>
          {line}
        </Text>
      ) : null}
      {done ? (
        <View style={styles.status} accessibilityLiveRegion="polite">
          <LineIcon name="check" size={13} color={colors.ok} variant="footnote" />
          <Text variant="footnote" tone="ok" style={styles.grow}>
            {done}
          </Text>
        </View>
      ) : typing && target ? (
        <>
          <Locked when={reply.isPending} keepKeyboard>
            <TextArea
              multiline={false}
              textAlignVertical="center"
              minHeight={TOUCH}
              value={draft}
              onChangeText={setDraft}
              autoFocus
              placeholder={t("island.placeholder")}
              accessibilityLabel={t("island.reply")}
              returnKeyType="send"
              onSubmitEditing={() => answer(draft)}
              editable={!reply.isPending}
              keyboardAppearance={scheme}
            />
          </Locked>
          <View style={styles.buttons}>
            <Button
              variant="ghost"
              size="sm"
              label={t("common.cancel")}
              disabled={reply.isPending}
              onPress={() => {
                setFailed(false);
                setTyping(false);
              }}
            />
            <Button
              variant="primary"
              tint={tint}
              size="sm"
              label={t("island.send")}
              loading={reply.isPending}
              disabled={!draft.trim()}
              onPress={() => answer(draft)}
            />
          </View>
        </>
      ) : (
        <>
          {readOnly ? (
            <View style={styles.status}>
              <LineIcon name="lock" size={13} color={colors.muted} variant="footnote" />
              <Text variant="footnote" style={styles.grow}>
                {t("deleting.composer")}
              </Text>
            </View>
          ) : null}
          {suggestions.length && target ? (
            <View>
              {suggestions.map((s, index) => (
                <RowPressable
                  key={s}
                  style={styles.choice}
                  accessibilityRole="button"
                  accessibilityLabel={s}
                  disabled={reply.isPending}
                  onPress={() => answer(s, true)}
                >
                  <View style={styles.choiceKey}>
                    <Text variant="footnote" tone="muted">
                      {index + 1}
                    </Text>
                  </View>
                  <Text variant="callout" style={styles.grow}>
                    {s}
                  </Text>
                </RowPressable>
              ))}
              <RowPressable
                style={styles.choice}
                accessibilityRole="button"
                accessibilityLabel={t("ask.otherAnswer")}
                disabled={reply.isPending}
                onPress={() => setTyping(true)}
              >
                <View style={styles.choiceKey}>
                  <Icon name="pen" size={16} color={colors.muted} />
                </View>
                <Text variant="callout" tone="muted" style={styles.grow}>
                  {t("ask.otherAnswer")}
                </Text>
              </RowPressable>
            </View>
          ) : canOpen || target ? (
            <View style={target && canOpen ? styles.buttons : undefined}>
              {canOpen ? (
                <Button
                  variant={primary ? "primary" : target ? "ghost" : "secondary"}
                  tint={primary ? tint : undefined}
                  size="sm"
                  wide={!target}
                  label={primary && waiting?.action === "review" ? t("island.review") : t("island.open")}
                  onPress={open}
                />
              ) : null}
              {target ? (
                <Button
                  variant="primary"
                  tint={tint}
                  size="sm"
                  wide={!canOpen}
                  label={t("island.reply")}
                  onPress={() => setTyping(true)}
                />
              ) : null}
            </View>
          ) : null}
        </>
      )}
      {failed ? (
        <Text variant="footnote" tone="danger" accessibilityLiveRegion="polite">
          {t("island.failed")}
        </Text>
      ) : null}
    </View>
  );
}

const faceOf = (n: AppNotification) => {
  const a = n.actors[0];
  return a ? { type: a.type === "agent" ? "agent" : "person", id: a.id } : null;
};

/** A workspace notice without an actor uses a bell. Only the small reminder needs a round face. */
function IslandFace({ n, size, round = false }: { n: AppNotification; size: number; round?: boolean }) {
  const { colors } = useTheme();
  const who = faceOf(n);
  const radius = round ? size / 2 : undefined;
  if (who) return <Face who={who} size={size} radius={radius} framed={round} />;
  return (
    <View
      style={[
        styles.sysFace,
        { backgroundColor: colors.chip, width: size, height: size, borderRadius: radius ?? size * 0.3 },
      ]}
    >
      <Icon name="bell" size={Math.round(size * 0.48)} color={colors.ink2} />
    </View>
  );
}

const styles = StyleSheet.create({
  place: { position: "absolute", left: 0, right: 0, alignItems: "center", zIndex: 100 },
  frame: { alignItems: "center" },
  content: { overflow: "hidden" },
  veil: { position: "absolute" },
  tail: { position: "absolute", left: 0, right: 0, bottom: -56, height: 56 },
  sysFace: { alignItems: "center", justifyContent: "center" },
  bar: { flex: 1, flexDirection: "row" },
  summary: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: MEDIA_ROW.row.gap,
    paddingHorizontal: 8,
  },
  see: { justifyContent: "center" },
  grow: { flex: 1, minWidth: 0 },
  names: { fontWeight: "600" },
  count: { paddingHorizontal: 8, minHeight: 24, borderRadius: 12, justifyContent: "center" },
  countText: { fontWeight: "600", fontVariant: ["tabular-nums"] },
  small: { flex: 1, flexDirection: "row", alignItems: "center" },
  smallSplit: { justifyContent: "space-between", paddingLeft: (CAMERA.height - SMALL_FACE) / 2, paddingRight: 16 },
  smallTogether: { gap: 8, justifyContent: "center", paddingHorizontal: 16 },
  reminder: { position: "absolute", top: 0, bottom: -32 },
  smallLabel: { flexShrink: 1, fontWeight: "600" },
  row: { paddingHorizontal: 8, paddingVertical: 16, gap: 12 },
  choice: { minHeight: TOUCH, flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8 },
  choiceKey: { width: 24, alignItems: "center" },
  head: { flexDirection: "row", alignItems: "center", gap: MEDIA_ROW.card.gap },
  channel: { flexDirection: "row", alignItems: "flex-start", gap: 4 },
  end: { flexDirection: "row", alignItems: "center", gap: 8 },
  buttons: {
    maxWidth: "100%",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginLeft: "auto",
    justifyContent: "flex-end",
  },
  status: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  all: { alignItems: "center", paddingBottom: 12 },
});
