import { TrueSheetOverlay } from "@lodev09/react-native-true-sheet";
import { useIsFocused } from "expo-router";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type AccessibilityActionEvent,
  AccessibilityInfo,
  I18nManager,
  Platform,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import { useKeyboardContext } from "react-native-keyboard-controller";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { AgentAvatar } from "@/agent/AgentAvatar";
import { type AgentLookInput, lookOf } from "@/agent/looks";
import { useCallBarRoom } from "@/features/calls/bar";
import { CodeWords } from "./CodeWords";
import { activeWindowFold, TOAST_SIDE, toastInsets } from "./fold-room";
import { Glass } from "./Glass";
import { haptics } from "./haptics";
import { Icon, type IconName } from "./Icon";
import { PRESS_DELAY } from "./PressScale";
import { appColors, type Scheme, skyAccent, type ToastTone, toastToneOf, toneColor, withAccent } from "./palette";
import { usePane } from "./pane";
import { Text } from "./Text";
import { useWindowFold } from "./TwoPane";
import { motion, ThemeColorsOverride, useTheme } from "./theme";
import { onAnchors, publishAnchor, publishedAnchors, snackbarFloor, type ToastAnchor } from "./toast-anchors";
import { CHROME_MAX_SCALE, weights } from "./type-scale";

export interface ToastInput {
  title: string;
  subtitle?: string;
  /** Default: a check (done). Android's snackbar shows none. */
  icon?: IconName;
  /** The icon's color; by default from the icon (`toastToneOf`: a failure, done, anything else). */
  tone?: ToastTone;
  /** Show this agent's face instead of the icon (looks from `rememberAgentLooks`). Not on Android's snackbar. */
  agentId?: string;
  /** Or pass the look directly. */
  agent?: AgentLookInput;
  /** A face drawn by the caller (a person's photo, an agent's), 24 points, in place of the icon. Not on Android's snackbar. */
  face?: ReactNode;
  /**
   * One word at the toast's end that acts on what it reports ("Desfazer" after "Feito"): the toast stays longer
   * (`ACTION_MS`, Android's `SNACK_ACTION_MS`) and tapping the word runs it and puts the toast away.
   */
  action?: { label: string; onPress: () => void };
}

type ToastFn = (input: ToastInput) => void;
type Shown = ToastInput & { key: number };

const ToastContext = createContext<ToastFn | null>(null);
/** How long a plain toast stays; one with an action waits for the hand. */
const SHOW_MS = 2600;
const ACTION_MS = 5000;
/** Held and let go, a toast near its end still stays this long: time to read it once the finger is off it. */
const RESUME_MS = 1000;
/** How long the toast takes to arrive, and to leave (faster: the reading is done). */
const ENTER_MS = 280;
const LEAVE_MS = 220;
/** Gone from the screen (faded out) by then: the next toast may come in. */
const GONE_MS = LEAVE_MS + 40;
/** The toast's corner and the room around its icon tile: the tile's corner is the toast's less that room (concentric). */
const TOAST_R = 22;
const TOAST_PAD = 10;
/** Where the toast rests off screen, above the top edge. */
const HIDDEN_Y = -160;
/** A swipe up this far, or a flick, puts it away. */
const DISMISS_Y = -28;
const FLICK = -600;
/** Back home after a swipe that didn't put it away, with the finger's speed (read from the UI thread). */
const SNAP_BACK = motion.snap;
/** The action's word takes a tap this far before it too (a finger's 44 around a short word). */
const ACTION_SLOP = 10;

const ANDROID = Platform.OS === "android";

/**
 * Android's toast is Material 3's snackbar (SnackbarTokens, Snackbar.kt, SnackbarHost.kt). It stays Material's short
 * time, or its long one with an action, each as long as the person's accessibility timeout asks (`stayOf`).
 */
const SNACK_MS = 4000;
const SNACK_ACTION_MS = 10000;
/** It comes in on the emphasized decelerate curve and leaves on the emphasized accelerate one (MotionTokens). */
const SNACK_IN = { duration: 300, easing: Easing.bezier(0.05, 0.7, 0.1, 1) };
const SNACK_OUT = { duration: 200, easing: Easing.bezier(0.3, 0, 0.8, 0.15) };
/** Gone from the screen (faded out) by then: the next one may come in. */
const SNACK_GONE_MS = SNACK_OUT.duration + 40;
/** It grows in from 80% as it fades in and shrinks back as it fades out (SnackbarHost's FadeInFadeOutWithScale). */
const SNACK_FROM = 0.8;
/** Its room over what is under it: Compose pads its snackbar 12 all round, the toast's sides. */
const SNACK_GAP = TOAST_SIDE;
/**
 * Android's own snackbar goes with a swipe toward the end (SwipeDismissBehavior, start to end): let go past half its
 * width, or flung that way faster than the system's least fling (50 a second; flung back, it stays), and it fades out
 * from a tenth of its width to six tenths as it goes.
 */
const SWIPE_AWAY = 0.5;
const SWIPE_FLING = 50;
const SWIPE_FADE_FROM = 0.1;
const SWIPE_FADE_TO = 0.6;
/** Toward the end of a line: the right, or the left in a right-to-left language. */
const TO_END = I18nManager.isRTL ? -1 : 1;
/** The pressed action's state layer: its own color at 10% (StateLayerTokens' PressedOpacity). */
const PRESSED_LAYER = 0.1;

const noop: ToastFn = () => {};

/**
 * `const toast = useToast(); toast({ title, subtitle?, icon?, agentId?, action? })`: a glass note from the top (on
 * Android, Material's snackbar at the bottom).
 */
/** A toast's haptic by its tone (`toastToneOf`): the system's own failure, warning and success patterns, else a tap. */
export function toastHaptic(tone: ToastTone) {
  if (tone === "danger") haptics.error();
  else if (tone === "warning") haptics.warning();
  else if (tone === "success") haptics.success();
  else haptics.light();
}

export function useToast(): ToastFn {
  return useContext(ToastContext) ?? noop;
}

/**
 * How much less than the keyboard's height a riding anchor published inside rises by when it doesn't say itself
 * (`ToastAnchor.keyboardLift`): the `opened` offset of the `KeyboardStickyView` it is drawn in, for a bar that publishes
 * itself and knows nothing of the view that carries it (a settings form's docked `BottomBar`). None: the whole height.
 */
const KeyboardLiftContext = createContext(0);

/**
 * Android: a riding anchor published inside (`useToastAnchor`) rises by the keyboard's height less `lift`, the `opened`
 * offset of the `KeyboardStickyView` around it, unless it says otherwise. Draws nothing of its own; iOS reads none.
 */
export function ToastKeyboardLift({ lift, children }: { lift: number; children: ReactNode }) {
  return <KeyboardLiftContext.Provider value={lift}>{children}</KeyboardLiftContext.Provider>;
}

/**
 * Publishes what sits at the bottom of the screen (`ToastAnchor`) while the caller is mounted and passes one; null
 * while it has nothing there (a tab root under a pushed screen). Android's snackbar keeps over the one that stands
 * highest with the keyboard taken into account (`snackbarFloor`), and over the system's navigation when there is none.
 * A riding one with no `keyboardLift` of its own takes the sticky view's around it (`ToastKeyboardLift`). iOS's toast
 * comes from the top and reads none.
 */
export function useToastAnchor(anchor: ToastAnchor | null) {
  const carried = useContext(KeyboardLiftContext);
  const height = anchor?.height;
  const rides = anchor?.ridesKeyboard === true;
  const lift = rides ? (anchor?.keyboardLift ?? carried) : 0;
  useEffect(() => {
    if (!ANDROID || height === undefined) return;
    return publishAnchor({ height, ridesKeyboard: rides, keyboardLift: lift });
  }, [height, rides, lift]);
}

/**
 * Android: a bar docked at the foot of the screen it is drawn in, published while that screen is the one in view (a
 * screen pushed over it, or another tab, takes it back). `height`: the bar's, from that screen's bottom edge, which in
 * a pane (ADR 0212) stands over the window's by the pane's `below`. `keyboardLift`: a riding bar's, the `opened` offset
 * its sticky view is given, as it is (no `below` added: the conversation's `lift` holds it already). Draws nothing;
 * render it only on Android, so iOS's screens read no focus for it.
 */
export function ToastAnchorInView({
  height,
  ridesKeyboard = false,
  keyboardLift,
}: {
  height: number;
  ridesKeyboard?: boolean;
  keyboardLift?: number;
}) {
  const inView = useIsFocused();
  const below = usePane()?.below ?? 0;
  useToastAnchor(inView && height > 0 ? { height: height + below, ridesKeyboard, keyboardLift } : null);
  return null;
}

/** What the person's accessibility timeout ("Time to take action") makes of each of the snackbar's times. */
const stays = new Map<number, number>();

/** How long a snackbar of this time stays: as long as the system recommends once it has said, else the time itself. */
const stayOf = (ms: number) => stays.get(ms) ?? ms;

/** Asks the system again (the setting may have changed since): the next snackbar of this time stays that long. */
function askStay(ms: number) {
  AccessibilityInfo.getRecommendedTimeoutMillis(ms)
    .then((recommended) => {
      stays.set(ms, Math.max(ms, recommended));
    })
    .catch(() => {});
}

/**
 * Provides `useToast` and draws the toast above everything (place it once, near the root). One toast at a time: a new
 * one while another shows waits for it to leave, then comes in (only the latest waits).
 */
export function ToastHost({ children }: { children?: ReactNode }) {
  const [toasts, setToasts] = useState<{ shown: Shown | null; next: Shown | null }>({ shown: null, next: null });
  const counter = useRef(0);
  const toast = useCallback<ToastFn>((input) => {
    counter.current += 1;
    const item = { ...input, key: counter.current };
    setToasts((now) => (now.shown ? { shown: now.shown, next: item } : { shown: item, next: null }));
  }, []);
  // Only the toast on screen can hand over to the next one.
  const gone = useCallback((key: number) => {
    setToasts((now) => (now.shown?.key === key ? { shown: now.next, next: null } : now));
  }, []);
  // Android: the person's accessibility timeout for both of the snackbar's times, asked ahead, so its time starts at once.
  useEffect(() => {
    if (!ANDROID) return;
    askStay(SNACK_MS);
    askStay(SNACK_ACTION_MS);
  }, []);
  return (
    <ToastContext.Provider value={toast}>
      {children}
      {toasts.shown ? (
        ANDROID ? (
          <SnackbarLayer>
            <SnackbarView key={toasts.shown.key} item={toasts.shown} replaced={toasts.next !== null} onGone={gone} />
          </SnackbarLayer>
        ) : (
          <ToastLayer>
            <ToastView key={toasts.shown.key} item={toasts.shown} replaced={toasts.next !== null} onGone={gone} />
          </ToastLayer>
        )
      ) : null}
    </ToastContext.Provider>
  );
}

/**
 * Where the toast is drawn: TrueSheet's overlay, a layer of its own that the library keeps above every sheet it
 * presents (the app's sheets are all TrueSheet) and that VoiceOver still reaches while a sheet is up. Mounted only
 * while a toast shows, so it is put on top of whatever is on screen then (a screen presented whole included); touches
 * that miss the toast go through to what is under it. Gestures need a root of their own there, as tall as the toast
 * alone: on Android a touch passes through only where no view of the layer is. The overlay fills the window, so the
 * window's fold applies as it is: folded like a book, the toast keeps to the half past the fold (ADR 0212).
 */
function ToastLayer({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  // Never on the call's own buttons.
  const call = useCallBarRoom();
  const sides = toastInsets(width, activeWindowFold(useWindowFold()));
  return (
    <TrueSheetOverlay>
      {/* As wide as the screen (or the half past the fold), the capsule centered in it: only the capsule takes a
          touch, the sides let it through. */}
      <GestureHandlerRootView
        pointerEvents="box-none"
        style={[styles.layer, { top: insets.top + call + 6, left: sides.left, right: sides.right }]}
      >
        {children}
      </GestureHandlerRootView>
    </TrueSheetOverlay>
  );
}

/**
 * The toast: it drops in from the top on a strong ease-out (no bounce: nobody threw it) and leaves the way it came,
 * a little faster. It goes by itself after a while; a finger on it holds it there, and its time runs on once the
 * finger lifts. A tap puts it away; so does a swipe up, which follows the finger 1:1 (a pull down resists, the toast
 * lives above) and lets go on distance or on a flick, the spring seeded with the finger's speed. With an action, it
 * waits longer and the word at its end runs it. A newer toast makes it leave first.
 */
function ToastView({ item, replaced, onGone }: { item: Shown; replaced: boolean; onGone: (key: number) => void }) {
  const { colors, shadows, reducedMotion } = useTheme();
  const y = useSharedValue(reducedMotion ? 0 : HIDDEN_Y);
  const opacity = useSharedValue(0);
  const goneRef = useRef(onGone);
  goneRef.current = onGone;
  // Gone once: the timer, a tap, a swipe, the action or a newer toast may each ask for it.
  const leaving = useRef(false);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const goneTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // When it hides by itself, and what was left of that when a finger took hold of it.
  const due = useRef(0);
  const left = useRef(0);

  const leave = useCallback(
    (velocity = 0) => {
      if (leaving.current) return;
      leaving.current = true;
      if (hideTimer.current) clearTimeout(hideTimer.current);
      hideTimer.current = null;
      opacity.set(withTiming(0, { duration: LEAVE_MS, easing: motion.easeOut }));
      if (reducedMotion) y.set(0);
      else y.set(withSpring(HIDDEN_Y, { ...motion.settle, velocity, overshootClamping: true }));
      goneTimer.current = setTimeout(() => goneRef.current(item.key), GONE_MS);
    },
    [item.key, opacity, reducedMotion, y],
  );

  const arm = useCallback(
    (ms: number) => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      due.current = Date.now() + ms;
      hideTimer.current = setTimeout(() => leave(), ms);
    },
    [leave],
  );
  // A finger on the toast stops its time; lifted, the rest of it runs (a beat at least).
  const hold = useCallback(() => {
    if (leaving.current || !hideTimer.current) return;
    clearTimeout(hideTimer.current);
    hideTimer.current = null;
    left.current = Math.max(0, due.current - Date.now());
  }, []);
  const release = useCallback(() => {
    if (leaving.current || hideTimer.current) return;
    arm(Math.max(RESUME_MS, left.current));
  }, [arm]);

  // Felt as it comes in, in the same frame, by what it says: a failure buzzes as one, a done thing as one, the rest a
  // light tap. Once per toast (a toast replaced before it shows still came).
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the toast arrives
  useEffect(() => {
    toastHaptic(item.tone ?? toastToneOf(item.icon));
  }, []);

  useEffect(() => {
    if (leaving.current) return;
    y.set(reducedMotion ? 0 : withTiming(0, { duration: ENTER_MS, easing: motion.easeOut }));
    opacity.set(withTiming(1, { duration: reducedMotion ? LEAVE_MS : ENTER_MS, easing: motion.easeOut }));
    arm(item.action ? ACTION_MS : SHOW_MS);
  }, [y, opacity, reducedMotion, arm, item.action]);

  // A newer toast waits for this one: it leaves first, then the new one comes in.
  useEffect(() => {
    if (replaced) leave();
  }, [replaced, leave]);

  // No timer outlives the toast.
  useEffect(
    () => () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      if (goneTimer.current) clearTimeout(goneTimer.current);
    },
    [],
  );

  const dismiss = useCallback(() => leave(), [leave]);
  const onAction = item.action?.onPress;
  const act = useCallback(() => {
    haptics.light();
    onAction?.();
    leave();
  }, [leave, onAction]);

  // Every touch on the toast is one of its two gestures, the same in any layer it is drawn in. The swipe: finger down,
  // the toast is held and it is the finger (up freely, down with resistance); finger up, distance or a flick
  // dismisses, else it springs home with the finger's speed, and its time runs on. The tap (a finger that didn't
  // move): on the action's word it runs the action, anywhere else it puts the toast away.
  const start = useSharedValue(0);
  // Where the action's word starts in the toast, its slop included (none: never), to dim it under the finger.
  const actionFrom = useSharedValue(Number.POSITIVE_INFINITY);
  const { place, tapped } = useActionTap(act, dismiss);
  const actionDown = useSharedValue(0);
  const gesture = useMemo(() => {
    const pan = Gesture.Pan()
      .activeOffsetY([-6, 6])
      .onBegin(() => {
        scheduleOnRN(hold);
      })
      .onStart(() => {
        start.set(y.get());
      })
      .onUpdate((e) => {
        const next = start.get() + e.translationY;
        y.set(next <= 0 ? next : rubberband(next));
      })
      .onEnd((e) => {
        if (y.get() < DISMISS_Y || e.velocityY < FLICK) {
          scheduleOnRN(leave, e.velocityY);
        } else {
          y.set(withSpring(0, { ...SNAP_BACK, velocity: e.velocityY }));
        }
      })
      .onFinalize(() => {
        scheduleOnRN(release);
      });
    const tap = Gesture.Tap()
      .maxDistance(10)
      .onBegin((e) => {
        // The word dims under the finger a beat late, as the kit's presses do: a swipe that starts on it never flashes.
        if (e.x >= actionFrom.get()) actionDown.set(withDelay(PRESS_DELAY, withTiming(1, { duration: 0 })));
      })
      .onEnd((e, success) => {
        if (success) scheduleOnRN(tapped, e.x);
      })
      .onFinalize(() => {
        actionDown.set(0);
      });
    // The swipe first: a tap counts only once the finger lifts without having moved.
    return Gesture.Exclusive(pan, tap);
  }, [actionDown, actionFrom, hold, leave, release, start, tapped, y]);

  const style = useAnimatedStyle(() => ({ opacity: opacity.get(), transform: [{ translateY: y.get() }] }));
  const actionStyle = useAnimatedStyle(() => ({ opacity: 1 - 0.4 * actionDown.get() }));
  const look = item.agent ?? (item.agentId ? lookOf(item.agentId) : undefined);
  const tone = item.tone ?? toastToneOf(item.icon);

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View
        accessibilityLiveRegion="polite"
        accessibilityRole="alert"
        // VoiceOver's escape (a two-finger scrub) puts it away, as a tap does.
        onAccessibilityEscape={dismiss}
        style={[styles.box, { boxShadow: shadows.e3 }, style]}
      >
        {/* A calm capsule on the screen's glass: the tone is the icon's color alone, no plate behind it and no tint. */}
        <Glass intensity={70} style={styles.glass}>
          {item.face ? (
            item.face
          ) : look ? (
            <AgentAvatar agent={look} size={24} />
          ) : (
            <Icon name={item.icon ?? "check"} size={18} color={toneColor(colors, tone)} />
          )}
          <View style={styles.words}>
            <Text variant="subhead" numberOfLines={1} style={styles.title}>
              <CodeWords text={item.title} />
            </Text>
            {item.subtitle ? (
              <Text variant="footnote" numberOfLines={2}>
                {item.subtitle}
              </Text>
            ) : null}
          </View>
          {item.action ? (
            // A button to screen readers (their double tap is its "activate"); the toast's tap runs it for a finger.
            <Animated.View
              accessible
              accessibilityRole="button"
              accessibilityLabel={item.action.label}
              accessibilityActions={ACTIVATE}
              onAccessibilityAction={(e: AccessibilityActionEvent) => {
                if (e.nativeEvent.actionName === "activate") act();
              }}
              onLayout={(e) => {
                const from = e.nativeEvent.layout.x - ACTION_SLOP;
                place.current = { from, to: Number.POSITIVE_INFINITY };
                actionFrom.set(from);
              }}
              style={[styles.action, actionStyle]}
            >
              <Text
                variant="subhead"
                numberOfLines={1}
                maxFontSizeMultiplier={CHROME_MAX_SCALE}
                style={styles.actionText}
              >
                {item.action.label}
              </Text>
            </Animated.View>
          ) : null}
        </Glass>
      </Animated.View>
    </GestureDetector>
  );
}

const ACTIVATE = [{ name: "activate" as const }];

/**
 * What a tap on a toast does: on its action (`place`) it runs it, anywhere else it puts the toast away. Decided here,
 * where the place always comes before a tap on it. The finger's side hears of the place later: on a phone still busy
 * with what the toast reports, a tap on "Desfazer" would only put the toast away.
 */
function useActionTap(act: () => void, dismiss: () => void) {
  const place = useRef({ from: Number.POSITIVE_INFINITY, to: Number.NEGATIVE_INFINITY });
  const tapped = useCallback(
    (x: number) => {
      if (x >= place.current.from && x <= place.current.to) act();
      else dismiss();
    },
    [act, dismiss],
  );
  return { place, tapped };
}

/** Pulled down past rest, the toast follows less the further it goes (it lives above, there is nothing below). */
function rubberband(overshoot: number, dimension = 80, constant = 0.55) {
  "worklet";
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
}

/**
 * Where Android's snackbar is drawn: TrueSheet's overlay too (above every sheet, touches that miss it going through),
 * at the window's bottom, `SNACK_GAP` over what stands highest there (`useToastAnchor`; none: the system's navigation)
 * and over the keyboard while it is up, as they move (`snackbarFloor`). The keyboard's values are keyboard-controller's
 * own, read without its hooks' change of the window's keyboard mode.
 */
function SnackbarLayer({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const sides = toastInsets(width, activeWindowFold(useWindowFold()));
  // The same list until an anchor comes or goes: the worklet below is made again only then.
  const anchors = useSyncExternalStore(onAnchors, publishedAnchors);
  const { height: keyboard, progress } = useKeyboardContext().reanimated;
  const navigation = insets.bottom;
  const lift = useAnimatedStyle(() => {
    const floor = snackbarFloor(anchors, keyboard.get(), progress.get(), navigation);
    return { transform: [{ translateY: -(floor + SNACK_GAP) }] };
  });
  return (
    <TrueSheetOverlay>
      {/* As wide as the screen less the snackbar's room at its sides; only the snackbar takes a touch. */}
      <Animated.View
        pointerEvents="box-none"
        style={[styles.snackLayer, { left: sides.left, right: sides.right }, lift]}
      >
        <GestureHandlerRootView pointerEvents="box-none" style={styles.snackRoot}>
          {children}
        </GestureHandlerRootView>
      </Animated.View>
    </TrueSheetOverlay>
  );
}

/**
 * The snackbar's colors, Material 3's inverse roles (SnackbarTokens): the theme's ink for its surface (InverseSurface),
 * the page's color for its words (InverseOnSurface), and for its action the accent at the step that reads there
 * (InversePrimary): the lighter one on light's dark snackbar, the light theme's own on dark's light one (5.1:1 and 4.9:1
 * in the design system's blue). What else sits on it (an inline code's pill) reads the other theme's colors.
 */
function useSnackbarColors() {
  const { colors, scheme } = useTheme();
  return useMemo(() => {
    const other: Scheme = scheme === "dark" ? "light" : "dark";
    // The workspace's accent (`AccentProvider`) on the other theme's colors too.
    const inside = withAccent(appColors(other), other, skyAccent());
    return {
      surface: scheme === "dark" ? colors.ink : colors.ink2,
      words: colors.bg,
      action: scheme === "dark" ? inside.agent : colors.agent2,
      inside,
    };
  }, [colors, scheme]);
}

/**
 * Android's toast is Material 3's snackbar: at the bottom, on the inverse surface, its words in one style with no icon
 * or face, and no haptic. It grows in as it fades in and shrinks back as it fades out (SnackbarHost); it goes by itself
 * after Material's time, a finger on it holding that time as the toast's does. A swipe toward the end follows the
 * finger and puts it away, as Android's own snackbar: let go past half its width or flung that way, it carries on with
 * the finger's speed and fades. A tap on its action runs it, anywhere else puts it away. A newer one makes it leave first.
 */
function SnackbarView({ item, replaced, onGone }: { item: Shown; replaced: boolean; onGone: (key: number) => void }) {
  const { reducedMotion } = useTheme();
  const look = useSnackbarColors();
  const opacity = useSharedValue(0);
  const scale = useSharedValue(reducedMotion ? 1 : SNACK_FROM);
  const x = useSharedValue(0);
  const width = useSharedValue(0);
  const goneRef = useRef(onGone);
  goneRef.current = onGone;
  // Gone once: the timer, a tap, a swipe, the action or a newer snackbar may each ask for it.
  const leaving = useRef(false);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const goneTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // When it hides by itself, and what was left of that when a finger took hold of it.
  const due = useRef(0);
  const left = useRef(0);

  // `swiped`: the finger threw it toward the end, where it carries on (it fades without shrinking).
  const leave = useCallback(
    (swiped = false) => {
      if (leaving.current) return;
      leaving.current = true;
      if (hideTimer.current) clearTimeout(hideTimer.current);
      hideTimer.current = null;
      opacity.set(withTiming(0, SNACK_OUT));
      if (!swiped && !reducedMotion) scale.set(withTiming(SNACK_FROM, SNACK_OUT));
      goneTimer.current = setTimeout(() => goneRef.current(item.key), SNACK_GONE_MS);
    },
    [item.key, opacity, reducedMotion, scale],
  );

  const arm = useCallback(
    (ms: number) => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      due.current = Date.now() + ms;
      hideTimer.current = setTimeout(() => leave(), ms);
    },
    [leave],
  );
  // A finger on it stops its time; lifted, the rest of it runs (a beat at least).
  const hold = useCallback(() => {
    if (leaving.current || !hideTimer.current) return;
    clearTimeout(hideTimer.current);
    hideTimer.current = null;
    left.current = Math.max(0, due.current - Date.now());
  }, []);
  const release = useCallback(() => {
    if (leaving.current || hideTimer.current) return;
    arm(Math.max(RESUME_MS, left.current));
  }, [arm]);

  // It comes in, and its time starts: the one the system recommends for it, asked again for the next one.
  useEffect(() => {
    if (leaving.current) return;
    opacity.set(withTiming(1, SNACK_IN));
    if (!reducedMotion) scale.set(withTiming(1, SNACK_IN));
    const time = item.action ? SNACK_ACTION_MS : SNACK_MS;
    arm(stayOf(time));
    askStay(time);
  }, [opacity, scale, reducedMotion, arm, item.action]);

  // A newer snackbar waits for this one: it leaves first, then the new one comes in.
  useEffect(() => {
    if (replaced) leave();
  }, [replaced, leave]);

  // No timer outlives it.
  useEffect(
    () => () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      if (goneTimer.current) clearTimeout(goneTimer.current);
    },
    [],
  );

  const dismiss = useCallback(() => leave(), [leave]);
  const onAction = item.action?.onPress;
  const act = useCallback(() => {
    onAction?.();
    leave();
  }, [leave, onAction]);

  // Every touch on it is one of its two gestures. The swipe: toward the end it is the finger from where the swipe took
  // it (the other way it stays put); let go, a fling decides by its way and a slow let-go by how far it went. The tap:
  // on the action it runs the action, anywhere else it puts the snackbar away.
  const start = useSharedValue(0);
  // Where the action sits in the snackbar, from its start edge to its end edge (none: never), to light it under the
  // finger.
  const actionFrom = useSharedValue(Number.POSITIVE_INFINITY);
  const actionTo = useSharedValue(Number.NEGATIVE_INFINITY);
  const { place, tapped } = useActionTap(act, dismiss);
  const actionDown = useSharedValue(0);
  const gesture = useMemo(() => {
    const pan = Gesture.Pan()
      .activeOffsetX([-6, 6])
      .onBegin(() => {
        scheduleOnRN(hold);
      })
      .onStart((e) => {
        start.set(x.get() - e.translationX);
      })
      .onUpdate((e) => {
        const next = start.get() + e.translationX;
        x.set(next * TO_END > 0 ? next : 0);
      })
      .onEnd((e) => {
        const wide = width.get();
        const away =
          Math.abs(e.velocityX) >= SWIPE_FLING ? e.velocityX * TO_END > 0 : x.get() * TO_END >= SWIPE_AWAY * wide;
        if (away && wide > 0) {
          if (!reducedMotion) {
            x.set(withSpring(TO_END * wide, { ...motion.settle, velocity: e.velocityX, overshootClamping: true }));
          }
          scheduleOnRN(leave, true);
        } else {
          x.set(withSpring(0, { ...SNAP_BACK, velocity: e.velocityX }));
        }
      })
      .onFinalize(() => {
        scheduleOnRN(release);
      });
    const tap = Gesture.Tap()
      .maxDistance(10)
      .onBegin((e) => {
        // The action's state layer shows a beat late, as the kit's presses do: a swipe that starts on it never flashes.
        if (e.x >= actionFrom.get() && e.x <= actionTo.get()) {
          actionDown.set(withDelay(PRESS_DELAY, withTiming(1, { duration: 0 })));
        }
      })
      .onEnd((e, success) => {
        if (success) scheduleOnRN(tapped, e.x);
      })
      .onFinalize(() => {
        actionDown.set(0);
      });
    // The swipe first: a tap counts only once the finger lifts without having moved.
    return Gesture.Exclusive(pan, tap);
  }, [actionDown, actionFrom, actionTo, hold, leave, reducedMotion, release, start, tapped, width, x]);

  const style = useAnimatedStyle(() => {
    const wide = width.get();
    const faded =
      wide > 0 ? (Math.abs(x.get()) - SWIPE_FADE_FROM * wide) / ((SWIPE_FADE_TO - SWIPE_FADE_FROM) * wide) : 0;
    return {
      opacity: opacity.get() * (1 - Math.min(1, Math.max(0, faded))),
      transform: [{ translateX: x.get() }, { scale: scale.get() }],
    };
  });
  const pressed = useAnimatedStyle(() => ({ opacity: PRESSED_LAYER * actionDown.get() }));
  const words = [styles.snackWords, { color: look.words }];

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View
        accessibilityLiveRegion="polite"
        accessibilityRole="alert"
        onLayout={(e) => width.set(e.nativeEvent.layout.width)}
        style={[styles.snack, item.action ? styles.snackBeside : null, { backgroundColor: look.surface }, style]}
      >
        {/* What sits on it reads the other theme's colors (an inline code's pill); its words are the page's color. */}
        <ThemeColorsOverride colors={look.inside}>
          <View style={styles.snackText}>
            <Text variant="subhead" numberOfLines={item.subtitle ? 1 : 2} style={words}>
              <CodeWords text={item.title} />
            </Text>
            {item.subtitle ? (
              <Text variant="subhead" numberOfLines={2} style={words}>
                {item.subtitle}
              </Text>
            ) : null}
          </View>
          {item.action ? (
            // A button to screen readers (their double tap is its "activate"); the snackbar's tap runs it for a finger.
            <View
              accessible
              accessibilityRole="button"
              accessibilityLabel={item.action.label}
              accessibilityActions={ACTIVATE}
              onAccessibilityAction={(e: AccessibilityActionEvent) => {
                if (e.nativeEvent.actionName === "activate") act();
              }}
              onLayout={(e) => {
                const { x: from, width: across } = e.nativeEvent.layout;
                place.current = { from, to: from + across };
                actionFrom.set(from);
                actionTo.set(from + across);
              }}
              style={styles.snackAction}
            >
              <Animated.View
                pointerEvents="none"
                style={[StyleSheet.absoluteFill, styles.snackPressed, { backgroundColor: look.action }, pressed]}
              />
              <Text
                variant="subhead"
                numberOfLines={1}
                maxFontSizeMultiplier={CHROME_MAX_SCALE}
                style={[styles.snackActionWord, { color: look.action }]}
              >
                {item.action.label}
              </Text>
            </View>
          ) : null}
        </ThemeColorsOverride>
      </Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  // Under the status bar, 12 from the screen's sides (`toastInsets`); as tall as the toast.
  layer: { position: "absolute", alignItems: "center" },
  // As wide as its words (a one-line toast is a pill), up to the layer's width.
  box: { borderRadius: TOAST_R, maxWidth: "100%" },
  glass: {
    borderRadius: TOAST_R,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: TOAST_PAD,
    paddingLeft: 14,
    paddingRight: 18,
    minHeight: 2 * TOAST_R,
  },
  words: { flexShrink: 1, minWidth: 0 },
  title: { fontWeight: weights.semibold },
  // The word stands on its own at the end: no plate; the tap takes it from `ACTION_SLOP` before it to the toast's end.
  action: { paddingLeft: 4, minHeight: 34, justifyContent: "center" },
  actionText: { fontWeight: weights.semibold },
  // Android's snackbar, at the window's bottom (`SnackbarLayer` lifts it); its root as tall as the snackbar.
  snackLayer: { position: "absolute", bottom: 0, alignItems: "center" },
  snackRoot: { alignSelf: "stretch", alignItems: "center" },
  // SnackbarTokens and Snackbar.kt: as wide as the screen allows up to 600, 4 at its corners (CornerExtraSmall), 48
  // tall for a line and 68 for two (its words 14 above and below), raised 6 (Level3), its words 16 from the start and
  // 16 from the end, or 8 to the end past an action, which sits 8 after them.
  snack: {
    width: "100%",
    maxWidth: 600,
    minHeight: 48,
    borderRadius: 4,
    elevation: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 16,
    paddingRight: 16,
  },
  snackBeside: { paddingRight: 8 },
  snackText: { flex: 1, minWidth: 0, paddingVertical: 14 },
  // Body Medium: 14/20 at the regular weight.
  snackWords: { fontWeight: weights.regular },
  // A text button (40 tall, 12 at its sides, fully round), its word in Label Large: 14/20 medium.
  snackAction: { minHeight: 40, paddingHorizontal: 12, borderRadius: 20, justifyContent: "center" },
  snackPressed: { borderRadius: 20 },
  snackActionWord: { fontWeight: weights.medium },
});
