import { joinDrafts, tooLongText, tooLongToSend } from "@agenteschat/client/lib/message-length";
import { applyFormat, FORMAT_KINDS, type FormatKind } from "@agenteschat/ui/format";
import { Canvas, Group, Path, Skia, vec } from "@shopify/react-native-skia";
import {
  type ComponentRef,
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Platform,
  Pressable,
  Text as RNText,
  ScrollView,
  StyleSheet,
  TextInput,
  type TextInputInstance,
  type TextStyle,
  useWindowDimensions,
  View,
} from "react-native";
import {
  GestureDetector,
  useExclusiveGestures,
  useLongPressGesture,
  useTapGesture,
} from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  cubicBezier,
  Easing,
  type EntryExitAnimationFunction,
  Extrapolation,
  FadeIn,
  FadeOut,
  interpolate,
  type SharedValue,
  useAnimatedProps,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import Svg, { Circle } from "react-native-svg";
import { scheduleOnRN } from "react-native-worklets";
import { PixelStop } from "@/agent/PixelMarks";
import { drafts } from "@/lib/drafts";
import { readValueSync, STORED, writeValueSync } from "@/lib/storage";
import { composerLayout, hintFits, hintWords, noteHint, recordingHintInset } from "./composer-layout";
import { PasteAnchor, type PastedImage } from "./EdgeBlur";
import { FADE_OUT } from "./entrances";
import { composerContent, composerGlass, composerSurface } from "./field-surface";
import { focusField } from "./focus-field";
import { Glass, liquidHere } from "./Glass";
import { haptics } from "./haptics";
import { Icon } from "./Icon";
import { PRESS_IN, PRESS_OUT, PressScale } from "./PressScale";
import { withAlpha } from "./palette";
import { TOUCH } from "./rhythm";
import { rippleOf } from "./ripple";
import { os, systemText } from "./Text";
import { useToast } from "./Toast";
import { useTheme } from "./theme";
import { CHROME_MAX_SCALE, CONTENT_MAX_SCALE, weights } from "./type-scale";
import { OnGlass, Rises } from "./useFieldSurface";

/** The "@" (or, with `sigil: "#"`, the channel) being typed right before the caret. */
export interface ComposerToken {
  start: number;
  query: string;
  sigil?: "#";
}

export interface ComposerMentionState {
  /** What follows "@" ("th"), or "#" when `sigil` says so. */
  query: string;
  sigil?: "#";
  /** Replaces "@th" with "@handle " and puts the caret after it. */
  pick: (handle: string) => void;
}

/**
 * How a message goes while an agent works: "join" reaches it at its next pause (a tap on send), "now"
 * makes it stop what it is doing and read the message at once (the send button held). Without an agent at work it is "join".
 */
export type SendHow = "join" | "now";

/**
 * An agent at work in the conversation: with text, the choice shows (to anyone who writes there); the empty
 * field's button stops it, only for who may stop it (`stop` is left out otherwise).
 */
export interface ComposerWorking {
  stop?: {
    /** The stop button's label ("Parar o Theo"). */
    label: string;
    onStop: () => void;
  };
}

/**
 * The "+" as the attachment panel's anchor (iOS, `AttachPanel`): the panel measures its circle to grow out of it, and
 * its glyph makes way while the panel is open (`out`, 0 → 1).
 */
export interface PlusAnchor {
  ref: RefObject<ComponentRef<typeof View> | null>;
  out: SharedValue<number>;
}

export interface ComposerProps {
  /** Liquid Glass over a conversation's soft edge on supported iPhones. */
  liquid?: boolean;
  placeholder: string;
  /** A short visual hint for larger type and for a name too long for the field, which keeps its full accessible name. */
  compactPlaceholder?: string;
  /** May return a promise. `false`: the words didn't go, and come back to the field. */
  onSend: (text: string, how: SendHow) => unknown;
  /** Someone is working here (null otherwise). */
  working?: ComposerWorking | null;
  /**
   * The "+" for attachments and actions; left out where there are none (the agent's computer). Its glyph alone in the
   * capsule, at its start, so the field is one shape, on both systems.
   */
  onPlus?: () => void;
  /** The "+" as the attachment panel's anchor (`PlusAnchor`). */
  plusAnchor?: PlusAnchor;
  /**
   * Where the "@"/"#" picker and the formatting bar are drawn when the screen puts them outside the box it measures
   * (`createComposerFloat`, drawn by `ComposerFloat`): they come and go with the keys typed and the words selected, and
   * inside a box whose height insets a list they moved the list (and the field under the finger) each time. Without it
   * they sit at the top of the composer.
   */
  float?: ComposerFloatSlot;
  /** The field's `nativeID` (the chat links it to the keyboard's drag-to-dismiss area). */
  inputNativeID?: string;
  /** While "@…" is typed right before the caret (and the field is focused): the card above the field. */
  mention?: (state: ComposerMentionState) => ReactNode;
  /** The "@" (or "#") token at the caret (`mentionQuery`); the composer doesn't know the rules itself. */
  mentionAt?: (text: string, caret: number) => ComposerToken | null;
  /** The text after a pick (`insertMention`). */
  insertMention?: (text: string, token: ComposerToken, handle: string) => { text: string; caret: number };
  /**
   * Text handed in from another screen ("Falar com o Theo" leaves "@theo " here): put in the field when it is
   * empty, and the field focused. Once per request (`at`). With `join` (a refused message coming back to be
   * changed) it goes in before whatever is being typed, so neither text is lost.
   */
  prefill?: { text: string; at: number; join?: boolean } | null;
  /**
   * An edit at the caret from outside the field ("Citar" puts a quote there): `apply` gets the words and the caret and
   * returns the new words and caret (null: nothing changes), once per request (`at`), and the field is focused.
   */
  insert?: { at: number; apply: (text: string, caret: number) => { text: string; caret: number } | null } | null;
  /** A change here brings the keyboard up ("Responder" on a message). */
  focusAt?: number;
  /** Right above the field (a call going on, an agent it names that can't answer). */
  banner?: ReactNode;
  /** What the next message answers (a message, part of a live file): the field's own first row, over its files. */
  quote?: ReactNode;
  /**
   * What waits to go with the message (photos, videos, files): inside the field on a row of its own across it, over the
   * words and the send button, as the phone's own messages hold them.
   */
  attachments?: ReactNode;
  /** Something waits above the field to go with the message (photos, files): send shows and sends with no words. */
  sendEmpty?: boolean;
  /**
   * The words are past the length limit (said above the field, the send held): this takes them as a text file
   * instead ("Enviar como arquivo"), and the field empties. Absent where no more files fit: the words say it.
   */
  onLongAsFile?: (text: string) => void;
  /** Pictures pasted in the field (iOS), to wait with the message's files. */
  onPasteImages?: ((images: PastedImage[]) => void) | undefined;
  /** Each change that leaves text in the field ("está digitando…" for the others; the screen throttles it). */
  onType?: (text: string) => void;
  /** The words on opening (a draft put back) and every change of them after (what the draft names, over the field). */
  onText?: (text: string) => void;
  /** The field took the focus. */
  onFocusField?: () => void;
  /**
   * Where the words wait when the person leaves before sending (a conversation, a thread): they are back in the field
   * when the person returns, until sent or erased. Kept on the phone (`lib/drafts.ts`), as the web keeps them.
   */
  draftKey?: string;
  /** The button in the empty field that opens the GIFs and stickers (null where neither can be sent). */
  media?: { label: string; onPress: () => void } | null;
  /**
   * Voice messages (null where they are off): `mic` in a field with no words (files may wait); while the mic is held,
   * `overlay` covers the field. Hands free or paused, `bar` is the take's row above the field, in the field's own
   * capsule (same height, radius, ring and inset), the field and the "+" stay usable, and the field's send hands the
   * words to `send`, which sends them with the take (and the files) as one message. `above` sits over the row (the
   * slide-to-cancel hint, the recording line).
   */
  voice?: {
    mic: ReactNode | null;
    overlay: ReactNode | null;
    bar: ReactNode | null;
    send: ((text: string) => Promise<boolean>) | null;
    above: ReactNode | null;
    active: boolean;
    /** Goes up each time a take was too short: the field shakes, as a refused entry does. */
    nope?: number;
  } | null;
}

const ANDROID = Platform.OS === "android";

/** The capsule's one-line height: iOS's round buttons 8 inside it, on Android Material's 40dp icon buttons 6 inside it. */
const FIELD = 52;
/**
 * The field's one-line height: the dock's first guess at its own height (`ChatScreen`'s `DOCK_LINE`) and the circle
 * the attachment panel grows from (`useAttachPanel`) read it.
 */
export const COMPOSER_FIELD = FIELD;

/**
 * Keep the native glass behind the controls so their touch targets can extend beyond its edges. `comes`: behind a part
 * that comes and goes, whose glass comes in by itself (`Glass`'s `on`) while the part rises (`Rises`) and its words
 * fade over it (`OnGlass`).
 */
export function ComposerBackdrop({ radius = FIELD / 2, comes = false }: { radius?: number; comes?: boolean }) {
  return (
    <Glass
      liquid
      interactive={false}
      {...(comes ? { on: true } : {})}
      style={[styles.fieldGlass, { borderRadius: radius }]}
    />
  );
}

/** The overlay's FADE_IN uses motion.easeOut. On release FADE_OUT uses the default ease-in-out. */
const COVER = { transitionTimingFunction: cubicBezier(0.23, 1, 0.32, 1) };
const UNCOVER = { transitionTimingFunction: "ease-in-out" as const };

/**
 * The round buttons in the capsule (the "+", the stickers, send, stop, the mic): 36 on iOS; on Android Material's icon
 * button, a 40dp container (IconButtonSmallTokens).
 */
const SEND = ANDROID ? 40 : 36;
/**
 * The formatting bar's buttons: 36 on iOS, the bar 44 tall with its 4 around them (a finger's target); Android's 40dp
 * icon buttons in a 48dp bar.
 */
const FORMAT_BUTTON = ANDROID ? 40 : 36;
/** Material's icon in an icon button, 24dp (IconButtonSmallTokens): every glyph of the field's buttons on Android. */
const ANDROID_GLYPH = 24;
/** How far the "+"'s glyph slides as the attachment panel takes its place. */
const PLUS_SLIDE = 12;
/**
 * Space around the round buttons inside the capsule: they sit centered on the first line. It is also the slop that
 * takes a button to the capsule's height under the finger, up to its own edges.
 */
const INSET = (FIELD - SEND) / 2;
/**
 * The corner of a card in the field's row of files (`attachments`): it sits `INSET` from the field's top and side, so
 * its corner is concentric with the field's.
 */
export const COMPOSER_FILE_RADIUS = FIELD / 2 - INSET;
/** Between the capsule's parts: the "+", the words, the stickers and the button at its end. */
const FIELD_GAP = 8;
/**
 * The capsule's columns, for what lines up with it over the field (the working line, `WorkingLine`): its inset, the
 * round buttons' size (the "+" at its start, the filled circle at its end) and the gap before the words. The words
 * start at `inset + button + gap` from the capsule's edge; the last button ends `inset` from the other.
 */
export const FIELD_COLUMNS = { inset: INSET, button: SEND, gap: FIELD_GAP } as const;
/**
 * The slop of a button's own box in the capsule, on Android: a touch outside a view's box never reaches what is inside
 * it there, so the box takes the button's slop too, and the capsule's height reaches the button.
 */
const BOX_SLOP = ANDROID ? INSET : undefined;

/** How long the send button is held to stop the agent and send; the ring around it fills meanwhile. */
const HOLD_SEND_MS = 600;
/**
 * The ring waits this long before it shows and starts to fill (it still closes at `HOLD_SEND_MS`): a quick tap on send
 * never flashes it.
 */
const RING_DELAY_MS = 120;
/** Around the send button, 4 past it on every side. */
const RING = SEND + 8;
const RING_PATH = (() => {
  // Paths are immutable in this Skia: they are made with a builder.
  const path = Skia.PathBuilder.Make();
  path.addCircle(RING / 2, RING / 2, RING / 2 - 2);
  return path.build();
})();
const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);
/**
 * The send button comes in from 0.85 and fading, on the strong ease-out with no overshoot, and leaves the same way:
 * it shows dozens of times a conversation, so it is quick and plain. With reduced motion it is simply there, or gone.
 */
const SEND_MS = 140;
const SEND_FROM = 0.85;
const SEND_IN: EntryExitAnimationFunction = () => {
  "worklet";
  return {
    initialValues: { opacity: 0, transform: [{ scale: SEND_FROM }] },
    animations: {
      opacity: withTiming(1, { duration: SEND_MS, easing: EASE_OUT }),
      transform: [{ scale: withTiming(1, { duration: SEND_MS, easing: EASE_OUT }) }],
    },
  };
};
const SEND_OUT: EntryExitAnimationFunction = () => {
  "worklet";
  return {
    initialValues: { opacity: 1, transform: [{ scale: 1 }] },
    animations: {
      opacity: withTiming(0, { duration: SEND_MS, easing: EASE_OUT }),
      transform: [{ scale: withTiming(SEND_FROM, { duration: SEND_MS, easing: EASE_OUT }) }],
    },
  };
};
/** The formatting bar and the sticker button fade in and out; built once, never while the field redraws. */
const BAR_IN = FadeIn.duration(140);
const BAR_OUT = FadeOut.duration(100);
/**
 * The formatting bar's buttons (`FORMAT_BUTTON`), 4 inside the bar. iOS: 2 apart, their slop above and below only
 * (36 by 44 each). Android: Material's 40dp icon buttons 8 apart with 4 of slop on every side, so each is a 48dp
 * target of its own, touching its neighbours' and never overlapping them, all inside the bar.
 */
const FORMAT_GAP = ANDROID ? 8 : 2;
const FORMAT_SLOP = ANDROID ? 4 : { top: 4, bottom: 4 };
/**
 * "Enviar como arquivo" on Android: its line takes the room of a 48dp target inside its own box, a touch outside the
 * box never reaching it there.
 */
const AS_FILE_PAD = (TOUCH - (systemText("footnote").lineHeight ?? TOUCH)) / 2;

/** Where a composer's floating parts go when the screen draws them outside its measured box (`ComposerProps.float`). */
export interface ComposerFloatSlot {
  get: () => ReactNode;
  set: (node: ReactNode) => void;
  subscribe: (listener: () => void) => () => void;
}

/** A slot for one composer's floating parts, made once per screen (`useState(createComposerFloat)`). */
export function createComposerFloat(): ComposerFloatSlot {
  let node: ReactNode = null;
  const listeners = new Set<() => void>();
  return {
    get: () => node,
    set: (next) => {
      if (next === node) return;
      node = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * Draws what the composer put in its slot, where the screen places this: the "@"/"#" picker or the formatting bar. It
 * redraws in the same frame as the composer (the slot is set in a layout effect), so nothing lags the keys.
 */
export function ComposerFloat({ slot }: { slot: ComposerFloatSlot }) {
  const node = useSyncExternalStore(slot.subscribe, slot.get, slot.get);
  return <>{node}</>;
}

/** `fn` as of the last render, behind a function that never changes: what it is handed to isn't redrawn for it. */
function useLatest<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...args: A) => ref.current(...args), []);
}

const sameToken = (a: ComposerToken | null, b: ComposerToken | null) =>
  a === b || (a !== null && b !== null && a.start === b.start && a.query === b.query && a.sigil === b.sigil);

/**
 * The field's shake each time `count` goes up (a voice take too short to send): a few points either way, settling,
 * on the UI thread; none with Reduce Motion.
 */
function useShake(count: number, reduced: boolean) {
  const shake = useSharedValue(0);
  useEffect(() => {
    if (!count || reduced) return;
    const step = (to: number, duration: number) => withTiming(to, { duration, easing: Easing.linear });
    shake.set(withSequence(step(-6, 45), step(6, 70), step(-4, 60), step(3, 50), step(0, 45)));
  }, [count, reduced, shake]);
  return useAnimatedStyle(() => ({ transform: [{ translateX: shake.get() }] }));
}

/**
 * The center of the app: one raised capsule that holds everything, the "+" for attachments and actions at its start,
 * the words, then its buttons at the end: the stickers' glyph alone, as the "+"'s, and the one that acts (the mic, send,
 * stop) in ink, the only filled circle. One line keeps them all on the same center line; longer text grows the capsule
 * upward and everything stays at the bottom. What the message answers (`quote`) is the capsule's first row.
 * GIFs and stickers (`media`) have their button at the empty field's end: they go as a message of their own, never
 * with words.
 * Formatting has no button in the row: while words are selected in the field, a bar of them (bold, italic, lists…)
 * shows right over it and writes Markdown around the selection, which stays selected.
 *
 * A key typed redraws the field once, for its words: where the caret went, whether words are selected and the "@"
 * being typed are kept as the keys go and redraw only when what they show changes, and the "+" and the send button
 * are pieces of their own that the words leave alone.
 *
 * While an agent works: the empty field's button is "Parar" (a rounded square), one
 * tap and it stops, no question asked (what it did stays and can continue); with text, a tap on send joins
 * what it is doing and holding the button (a ring of ink fills around it) stops it and sends. A light tap on
 * send (iOS only: Material's sends and picks play nothing on Android), a firm one on stop. The first time words go
 * into an agent's work with a tap, a toast says so, once: a line under the field came and went with the send button
 * and moved the conversation each time.
 *
 * The capsule floats on native glass in chat where available, a raised field elsewhere. 52 tall, its round buttons 36
 * on iOS and Material's 40dp icon buttons with 24dp glyphs on Android. With nothing typed, the mic at its end is the
 * filled circle (`ComposerProps.voice`), send takes its place.
 */
export function Composer({
  liquid = false,
  placeholder,
  compactPlaceholder,
  onSend,
  working = null,
  onPlus,
  plusAnchor,
  float,
  inputNativeID,
  mention,
  mentionAt,
  insertMention,
  prefill,
  insert,
  focusAt,
  banner,
  quote,
  attachments,
  sendEmpty = false,
  onLongAsFile,
  onPasteImages,
  onType,
  onText,
  onFocusField,
  draftKey,
  media,
  voice,
}: ComposerProps) {
  const theme = useTheme();
  const { colors, shadows, fieldEdges, reducedMotion } = theme;
  const glass = composerGlass(liquid && liquidHere, theme);
  const surface = composerSurface(colors, fieldEdges, os);
  const { t, i18n } = useTranslation();
  // An empty field is one line high on iOS (`oneLineIos`): emptied from code right after typing, a multiline field
  // kept the height of the words that had gone (its height is measured from the text the native side last reported,
  // and a late report of the old words won over the empty value: an empty five-line field after a long message).
  const fontScale = Math.min(useWindowDimensions().fontScale, CONTENT_MAX_SCALE);
  const emptyCap = Platform.OS === "ios" ? { maxHeight: oneLineIos(fontScale) } : null;
  const toast = useToast();
  const [text, setText] = useState(() => (draftKey ? drafts.get(draftKey) : ""));
  const tooLong = tooLongToSend(text);
  // Every change of the words is the draft too, kept on this phone; an empty field leaves none behind.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key is the conversation the field belongs to
  useEffect(() => {
    if (draftKey) drafts.set(draftKey, text);
  }, [text]);
  // The conversation closed, or gave its place to another one: its row in the list says what was left here.
  useEffect(() => () => drafts.left(), []);
  // A draft put back on opening counts too, and so does the screen's own reading changing (agents loaded later).
  useEffect(() => onText?.(text), [text, onText]);
  // The words as the keys left them, and where the caret and the selection are: read by what the next key, a pick or
  // a format does, never drawn themselves. The field's own events keep them current, in whichever order they come.
  const textRef = useRef(text);
  textRef.current = text;
  // A draft put back: the caret at its end, until the field says where it is.
  const caret = useRef(text.length);
  const range = useRef({ start: 0, end: 0 });
  // What is drawn from them, set only when it changes: the "@"/"#" being typed, and whether words are selected.
  const [token, setToken] = useState<ComposerToken | null>(null);
  const tokenRef = useRef<ComposerToken | null>(null);
  const [selecting, setSelecting] = useState(false);
  const selectingRef = useRef(false);
  // A selection the composer sets (after a pick or a format), held until the field reports its own.
  const [selection, setSelection] = useState<{ start: number; end: number } | undefined>(undefined);
  const [focused, setFocused] = useState(false);
  // Whether the person has held send once or was told how; read the first time it matters.
  const taught = useRef<boolean | null>(null);
  const input = useRef<TextInputInstance | null>(null);

  const retoken = (value: string, at: number) => {
    const next = mentionAt ? mentionAt(value, at) : null;
    if (sameToken(next, tokenRef.current)) return;
    tokenRef.current = next;
    setToken(next);
  };

  const prefillAt = prefill?.at;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per request (its time), whatever the text
  useEffect(() => {
    if (!prefill) return;
    const handed = prefill.text;
    const current = textRef.current;
    const next = prefill.join ? joinDrafts(handed, current) : current.trim() ? current : handed;
    put(next);
    focusField(input.current);
  }, [prefillAt]);
  const insertAt = insert?.at;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per request (its time), whatever the text
  useEffect(() => {
    const next = insert?.apply(textRef.current, caret.current);
    if (!next) return;
    put(next.text, next.caret);
    focusField(input.current);
  }, [insertAt]);
  useEffect(() => {
    if (focusAt) focusField(input.current);
  }, [focusAt]);
  const typed = text.trim().length > 0;
  const [wraps, setWraps] = useState(false);
  const { stacked, left, right } = composerLayout(text, wraps, Boolean(onPlus), INSET, SEND, FIELD_GAP);
  const plus = onPlus ? <PlusButton label={t("mobile.a11y.attach")} onPress={onPlus} anchor={plusAnchor} /> : null;
  const take = voice?.send ?? null;
  const has = typed || sendEmpty || Boolean(take);
  // The mic held: the field is the recording, nothing else shows around it.
  const holding = Boolean(voice?.overlay);
  const hintsInTray = recordingHintInset(FIELD, { glass, holding, tray: Boolean(attachments || quote) });
  const shownToken = focused && mention ? token : null;
  const stopMode = Boolean(working?.stop) && !has && !voice?.active;
  const button = has || stopMode;
  const mediaButton = media && !has ? media : null;
  // Files waiting don't take it away: a take started then goes with them.
  const mic = voice && !typed ? voice.mic : null;
  // The mic that comes back for the send button (the words sent or erased) comes in as the button does; the one the
  // field opens with is just there.
  const micReturns = useRef(false);
  if (typed) micReturns.current = true;
  // A take too short to send: the field shakes once, as a refused entry does (with the haptic and the line saying so).
  const shakeStyle = useShake(voice?.nope ?? 0, reducedMotion);

  // Words set from here leave no words selected. iOS reports no selection change for text set from code, so what
  // was selected before stayed "selected": the formatting bar floated over the field emptied by a send.
  const unselect = () => {
    if (!selectingRef.current) return;
    selectingRef.current = false;
    setSelecting(false);
  };
  /**
   * New words with the caret at `at` (the end by default), as a pick leaves them, or words handed back (a draft, a take
   * that didn't go): caret, token and selection all follow the new words, which no selection event will report.
   */
  const put = (next: string, at = next.length) => {
    textRef.current = next;
    caret.current = at;
    range.current = { start: at, end: at };
    unselect();
    setText(next);
    setSelection({ start: at, end: at });
    retoken(next, at);
  };
  /**
   * The words went: the field empties, its caret at the start, the focus kept. The caret is set with the words, as
   * `put` does: on iOS a multiline field emptied from code with no selection kept the height of the lines it had (a
   * two-line message left an empty two-line field after it was sent).
   */
  const clear = () => put("", 0);

  /** Words that didn't go, above what was typed since. */
  const giveBack = (value: string) => {
    if (value) put(joinDrafts(value, textRef.current));
  };

  const send = (how: SendHow) => {
    const value = textRef.current.trim();
    if (take) {
      if (tooLong) return;
      clear();
      void take(value).then((sent) => {
        if (!sent) giveBack(value);
      });
      return;
    }
    if ((!value && !sendEmpty) || tooLong) return;
    // The tap answers at once (its haptic is the press's): the field emptied and the button gone in this frame. The
    // send itself (the copy in the conversation, which redraws the whole list) follows on the next one: done in the
    // same render, the field waited for the conversation's redraw and the button felt slow on a long conversation.
    clear();
    const joining = working ? how : "join";
    requestAnimationFrame(async () => {
      if ((await onSend(value, joining)) === false) giveBack(value);
    });
  };

  const wasTaught = () => {
    taught.current ??= readValueSync(STORED.stopSendTaught) === "1";
    return taught.current;
  };
  const markTaught = () => {
    if (wasTaught()) return;
    taught.current = true;
    writeValueSync(STORED.stopSendTaught, "1");
  };
  const press = () => {
    // Past the limit the words can't go (the line above the field says why and offers the way out): the tap is
    // answered, never met with nothing.
    if (tooLong) {
      haptics.warning();
      return;
    }
    if (has) {
      if (!ANDROID) haptics.light();
      const joins = Boolean(working) && !take;
      send("join");
      // Once ever: the words went into the agent's work, and holding would have stopped it to read them now.
      if (joins && !wasTaught()) {
        markTaught();
        toast({ title: t("mobile.composer.holdToStop"), icon: "send" });
      }
      return;
    }
    if (!working?.stop) return;
    haptics.firm();
    working.stop.onStop();
  };
  // The button held while an agent works here: it stops and reads this at once. The haptic is the hold's own.
  const holdSend = () => {
    send("now");
    markTaught();
  };
  const holdHint = working && has && !take && !tooLong ? t("mobile.composer.holdToStop") : null;
  // The send button keeps these between the keys typed (it is drawn again only for what it shows).
  const onButton = useLatest(press);
  const onHold = useLatest(holdSend);

  const formatting = focused && selecting && !holding;
  const format = useLatest((kind: FormatKind) => {
    if (!ANDROID) haptics.selection();
    const { start, end } = range.current;
    const next = applyFormat(textRef.current, start, end, kind, { link: t("composer.format.linkText") });
    textRef.current = next.value;
    caret.current = next.end;
    range.current = { start: next.start, end: next.end };
    setText(next.value);
    setSelection({ start: next.start, end: next.end });
    retoken(next.value, next.end);
  });

  const pick = useLatest((handle: string) => {
    const at = tokenRef.current;
    if (!at || !insertMention) return;
    if (!ANDROID) haptics.selection();
    const next = insertMention(textRef.current, at, handle);
    put(next.text, next.caret);
  });

  // Over the field, in the screen's slot when it gives one: the formatting bar while words are selected, else the
  // picker while "@…" or "#…" is typed. Each is made again only when what it shows changes, so the keys typed between
  // leave it as it is.
  const formatBar = useMemo(
    () =>
      formatting ? (
        <Animated.View
          entering={reducedMotion ? undefined : BAR_IN}
          exiting={reducedMotion ? undefined : BAR_OUT}
          style={styles.formatBleed}
        >
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="always"
            contentContainerStyle={styles.formatRow}
          >
            <View
              accessibilityRole="toolbar"
              accessibilityLabel={t("composer.format.toolbar")}
              // Raised over the conversation, as the field under it.
              style={[styles.format, { backgroundColor: colors.raised, boxShadow: `${shadows.e1}, ${shadows.top}` }]}
            >
              {FORMAT_KINDS.map((kind) => (
                <PressScale
                  key={kind}
                  to={0.9}
                  haptic={false}
                  onPress={() => format(kind)}
                  accessibilityRole="button"
                  accessibilityLabel={t(`composer.format.${kind}`)}
                  // The send button's size: the slop reaches the finger's target without pushing the field.
                  hitSlop={FORMAT_SLOP}
                  style={styles.formatButton}
                >
                  <View style={styles.center}>
                    <Icon name={kind} size={ANDROID ? ANDROID_GLYPH : 20} color={colors.ink2} />
                  </View>
                </PressScale>
              ))}
            </View>
          </ScrollView>
        </Animated.View>
      ) : null,
    [formatting, reducedMotion, colors, shadows, t, format],
  );
  const picker = useMemo(
    () => (shownToken && mention ? mention({ query: shownToken.query, sigil: shownToken.sigil, pick }) : null),
    [shownToken, mention, pick],
  );
  const floating = formatBar ?? picker;
  // Handed to the slot after every draw, in the same frame (a layout effect), and taken back when the field goes.
  useLayoutEffect(() => {
    float?.set(floating);
  });
  useLayoutEffect(() => () => float?.set(null), [float]);

  return (
    <View>
      {float ? null : floating}
      {banner}
      {tooLong ? (
        <View
          accessibilityRole="alert"
          style={[styles.tooLong, ANDROID && styles.tooLongCentered, glass && styles.glassAlert]}
        >
          {glass ? <ComposerBackdrop radius={16} /> : null}
          <RNText
            maxFontSizeMultiplier={CHROME_MAX_SCALE}
            style={[systemText("footnote", weights.regular), { color: colors.danger }]}
          >
            {tooLongText(t, i18n.language, text.trim().length)}
            {onLongAsFile ? "" : ` ${t("channel.tooLong.fix")}`}
          </RNText>
          {onLongAsFile ? (
            // iOS: an 18-point line, 13 of slop around it gives the 44-point target. Android: the line in a 48dp box of
            // its own (`AS_FILE_PAD`), Material's press drawn over it.
            <Pressable
              accessibilityRole="button"
              hitSlop={ANDROID ? undefined : 13}
              android_ripple={rippleOf(colors.ripple)}
              style={ANDROID ? styles.asFile : undefined}
              onPress={() => {
                onLongAsFile(textRef.current.trim());
                clear();
              }}
            >
              <RNText
                maxFontSizeMultiplier={CHROME_MAX_SCALE}
                style={[systemText("footnote", weights.semibold), styles.tooLongAct, { color: colors.ink }]}
              >
                {t("channel.tooLong.asFile")}
              </RNText>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {hintsInTray ? null : glass && holding && voice?.above ? (
        <View pointerEvents="none" style={styles.guides}>
          <ComposerBackdrop radius={16} />
          {voice.above}
        </View>
      ) : (
        voice?.above
      )}
      {voice?.bar ? (
        <Rises
          glass={glass}
          exiting={reducedMotion ? undefined : FADE_OUT}
          style={[styles.bar, glass ? null : surface]}
        >
          {glass ? <ComposerBackdrop comes /> : null}
          {glass ? <OnGlass style={styles.barLine}>{voice.bar}</OnGlass> : voice.bar}
        </Rises>
      ) : null}
      <Animated.View style={[styles.capsule, glass ? null : surface, shakeStyle]}>
        {glass ? <ComposerBackdrop /> : null}
        {/* Fade the contents together on glass, keeping the input mounted and the attachments' full height.
            The glass, recording and live microphone stay outside this layer. */}
        <Animated.View
          aria-hidden={holding}
          pointerEvents={holding ? "none" : "auto"}
          style={[
            styles.field,
            { paddingLeft: onPlus ? INSET : 16, paddingRight: button || mediaButton || mic ? INSET : 14 },
            composerContent(glass, holding, reducedMotion),
            glass && (holding ? COVER : UNCOVER),
          ]}
        >
          {/* What the message answers and what goes with it: a row each across the field, over the words and the send
              button. */}
          {quote ? (
            <View hitSlop={BOX_SLOP} style={styles.ownRow}>
              {quote}
            </View>
          ) : null}
          {attachments ? <View style={styles.ownRow}>{attachments}</View> : null}
          <RNText
            pointerEvents="none"
            accessible={false}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[placeholderText, styles.measure, { left, right }]}
            numberOfLines={2}
            onTextLayout={(event) => setWraps(event.nativeEvent.lines.length > 1)}
          >
            {typed ? text : " "}
          </RNText>
          {stacked ? null : plus}
          <View style={stacked ? styles.wideInput : styles.inputBox}>
            {!text ? (
              <FieldHint
                whole={placeholder}
                short={compactPlaceholder ?? null}
                large={fontScale > CHROME_MAX_SCALE}
                color={colors.faint}
              />
            ) : null}
            <TextInput
              ref={input}
              {...(inputNativeID ? { nativeID: inputNativeID } : {})}
              value={text}
              onChangeText={(next) => {
                textRef.current = next;
                setText(next);
                retoken(next, caret.current);
                if (next.trim()) onType?.(next);
              }}
              {...(selection ? { selection } : {})}
              // The caret moves with every key: kept, not drawn. Only a change in what shows (the "@" picker, words
              // selected for the formatting bar) redraws the field.
              onSelectionChange={(e) => {
                const { start, end } = e.nativeEvent.selection;
                caret.current = end;
                range.current = { start, end };
                retoken(textRef.current, end);
                if (end > start !== selectingRef.current) {
                  selectingRef.current = end > start;
                  setSelecting(end > start);
                }
                if (selection) setSelection(undefined);
              }}
              multiline
              onFocus={() => {
                setFocused(true);
                onFocusField?.();
              }}
              onBlur={() => setFocused(false)}
              accessibilityLabel={placeholder}
              // Written at the size it is read at once sent.
              maxFontSizeMultiplier={CONTENT_MAX_SCALE}
              style={[inputText, styles.inputFill, { color: colors.ink }, text ? null : emptyCap]}
            />
            {PasteAnchor && onPasteImages ? (
              <PasteAnchor
                pointerEvents="none"
                collapsable={false}
                style={styles.pasteAnchor}
                onPasteImage={({ nativeEvent: { uri, name, type, size, width, height } }) =>
                  onPasteImages([{ uri, name, type, size, width, height }])
                }
              />
            ) : null}
          </View>
          {stacked ? (
            <>
              {plus}
              <View style={styles.spacer} />
            </>
          ) : null}
          {mediaButton ? (
            <Animated.View
              entering={reducedMotion ? undefined : BAR_IN}
              exiting={reducedMotion ? undefined : BAR_OUT}
              hitSlop={BOX_SLOP}
              style={styles.sendBox}
            >
              <PressScale
                to={0.9}
                unstable_pressDelay={0}
                onPress={mediaButton.onPress}
                accessibilityRole="button"
                accessibilityLabel={mediaButton.label}
                hitSlop={INSET}
                style={styles.media}
              >
                <View style={styles.center}>
                  <Icon name="sticker" size={ANDROID ? ANDROID_GLYPH : 20} color={colors.muted} />
                </View>
              </PressScale>
            </Animated.View>
          ) : null}
          {button ? (
            <SendButton
              stop={stopMode}
              label={stopMode && working?.stop ? working.stop.label : t("mobile.a11y.send")}
              onPress={onButton}
              holdHint={holdHint}
              onHold={onHold}
            />
          ) : null}
          {/* Reserve the mic's slot in the last line while its gesture stays above the recording. */}
          {mic ? <View style={styles.sendBox} /> : null}
        </Animated.View>
        {hintsInTray ? (
          <View pointerEvents="none" style={[styles.trayHints, hintsInTray]}>
            {voice?.above}
          </View>
        ) : null}
        {voice?.overlay ?? null}
        {mic ? (
          <Animated.View
            entering={micReturns.current && !reducedMotion ? SEND_IN : undefined}
            hitSlop={BOX_SLOP}
            style={styles.micBox}
          >
            {mic}
          </Animated.View>
        ) : null}
      </Animated.View>
    </View>
  );
}

/**
 * The "+", in the capsule at its start: the glyph alone, as the stickers' at its end, so the field reads as one shape and
 * only the button at its end is filled (a grey disc read as a sticker stuck on the field). On Android Material's 40dp
 * icon button with its 24dp glyph. A piece of its own, so the keys typed in the field never draw it again.
 */
const PlusButton = memo(function PlusButton({
  label,
  onPress,
  anchor,
}: {
  label: string;
  onPress: () => void;
  anchor?: PlusAnchor | undefined;
}) {
  const { colors } = useTheme();
  const out = anchor?.out;
  // The glyph makes way for the panel growing out of this circle: right and out, back once it has gone. The circle and
  // its target stay, so the tap that closes the panel lands where the one that opened it did.
  const glyph = useAnimatedStyle(() => {
    const o = out ? out.get() : 0;
    return {
      opacity: interpolate(o, [0, 0.75], [1, 0], Extrapolation.CLAMP),
      transform: [{ translateX: o * PLUS_SLIDE }],
    };
  });
  return (
    <PressScale
      to={0.9}
      unstable_pressDelay={0}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={INSET}
      style={styles.media}
    >
      {/* Measured where it doesn't move: the glyph inside slides. */}
      <View ref={anchor?.ref} collapsable={false} style={styles.center}>
        <Animated.View style={glyph}>
          <Icon name="plus" size={ANDROID ? ANDROID_GLYPH : 20} color={colors.ink2} />
        </Animated.View>
      </View>
    </PressScale>
  );
});

/** The ring's circle on Android: its radius (the stroke's middle, 2 inside the ring's box) and its length. */
const RING_R = RING / 2 - 2;
const RING_LENGTH = 2 * Math.PI * RING_R;
const RingCircle = Animated.createAnimatedComponent(Circle);

/**
 * The hold's ring on Android, in plain vector drawing: a Skia canvas that shows what is under it is a texture view of
 * its own there, made each time the button shows with words while an agent works. The same track and ink as iOS's,
 * from the top and clockwise, its share drawn by the stroke's dash on the UI thread; nothing shows before it starts.
 */
function HoldRing({ ring, track, ink }: { ring: SharedValue<number>; track: string; ink: string }) {
  const trackProps = useAnimatedProps(() => ({ opacity: ring.value > 0.001 ? 1 : 0 }));
  const arcProps = useAnimatedProps(() => ({
    opacity: ring.value > 0.001 ? 1 : 0,
    strokeDashoffset: RING_LENGTH * (1 - ring.value),
  }));
  return (
    <View style={styles.ring} pointerEvents="none">
      <Svg width={RING} height={RING}>
        <RingCircle
          cx={RING / 2}
          cy={RING / 2}
          r={RING_R}
          fill="none"
          stroke={track}
          strokeWidth={2}
          animatedProps={trackProps}
        />
        <RingCircle
          cx={RING / 2}
          cy={RING / 2}
          r={RING_R}
          fill="none"
          stroke={ink}
          strokeWidth={2.5}
          strokeLinecap="round"
          strokeDasharray={RING_LENGTH}
          transform={`rotate(-90 ${RING / 2} ${RING / 2})`}
          animatedProps={arcProps}
        />
      </Svg>
    </View>
  );
}

/**
 * The field's round button: the send arrow, or the stop square. It comes in (`SEND_IN`: from 0.85, fading, no
 * overshoot) on the glyph it shows, its value born with it: iOS draws a glyph still turning inside that entrance
 * blurry. On a button already there the two swap in place, one turning away as the other turns in.
 *
 * With `holdHint` (an agent at work and text to send), a tap sends and holding fills a ring of ink around the button
 * (Skia on iOS, `HoldRing` on Android), linear, for as long as the hold takes; the ring and its track show only after
 * `RING_DELAY_MS`, so a tap never flashes them. Let go early and it empties fast. The ring closed, a firm haptic lands
 * with it and the message goes "now". Both run on the UI thread; React hears of the tap and the hold only.
 *
 * Drawn again only when what it shows changes (its glyph, its label, the hold): its gestures are set up on the native
 * side each time it is, and a field that redrew it with every key did that with every key.
 */
const SendButton = memo(function SendButton({
  stop,
  label,
  onPress,
  holdHint,
  onHold,
}: {
  stop: boolean;
  label: string;
  onPress: () => void;
  /** What holding does, said to a screen reader; null when holding does nothing more than a tap. */
  holdHint: string | null;
  onHold: () => void;
}) {
  const { colors, reducedMotion } = useTheme();
  const fill = colors.ink;
  const onFill = colors.bg;
  const mode = useSharedValue(stop ? 1 : 0);
  useEffect(() => {
    const to = stop ? 1 : 0;
    // Both springs give their mass: with Reanimated 4's default of 4 they overshoot by half and take seconds to settle.
    mode.value = reducedMotion ? to : withSpring(to, { damping: 16, stiffness: 320, mass: 1 });
  }, [stop, reducedMotion, mode]);
  const sendGlyph = useAnimatedStyle(() => ({
    opacity: 1 - mode.value,
    transform: [{ scale: 1 - 0.6 * mode.value }, { rotate: `${45 * mode.value}deg` }],
  }));
  const stopGlyph = useAnimatedStyle(() => ({
    opacity: mode.value,
    transform: [{ scale: 0.4 + 0.6 * mode.value }, { rotate: `${-45 * (1 - mode.value)}deg` }],
  }));
  const glyphs = (
    <>
      <Animated.View style={[styles.glyph, sendGlyph]}>
        <Icon name="send" size={ANDROID ? ANDROID_GLYPH : 18} color={onFill} />
      </Animated.View>
      <Animated.View style={[styles.glyph, stopGlyph]}>
        <PixelStop size={13} color={onFill} moving={stop} />
      </Animated.View>
    </>
  );
  return (
    <Animated.View
      entering={reducedMotion ? undefined : SEND_IN}
      exiting={reducedMotion ? undefined : SEND_OUT}
      hitSlop={BOX_SLOP}
      style={styles.sendBox}
    >
      {holdHint !== null ? (
        <HoldSendButton label={label} holdHint={holdHint} onPress={onPress} onHold={onHold} fill={fill} onFill={onFill}>
          {glyphs}
        </HoldSendButton>
      ) : (
        <PressScale
          to={0.9}
          unstable_pressDelay={0}
          haptic={false}
          onPress={onPress}
          accessibilityRole="button"
          accessibilityLabel={label}
          hitSlop={INSET}
          // Android: Material's state layer in the glyph's color, on the ink (the theme's ripple vanishes on it).
          android_ripple={rippleOf(withAlpha(onFill, 0.2), { foreground: true })}
          style={[styles.send, { backgroundColor: fill }]}
        >
          {glyphs}
        </PressScale>
      )}
    </Animated.View>
  );
});

/** Only install the two native recognizers and the progress ring while a hold can interrupt active work. */
function HoldSendButton({
  label,
  holdHint,
  onPress,
  onHold,
  fill,
  onFill,
  children,
}: {
  label: string;
  holdHint: string;
  onPress: () => void;
  onHold: () => void;
  fill: string;
  onFill: string;
  children: ReactNode;
}) {
  const { colors, reducedMotion } = useTheme();
  const ring = useSharedValue(0);
  const pressed = useSharedValue(0);
  const held = useSharedValue(false);
  const trackOpacity = useDerivedValue(() => (ring.value > 0.001 ? 1 : 0));
  const holdNow = () => {
    haptics.firm();
    onHold();
  };
  const longPress = useLongPressGesture({
    minDuration: HOLD_SEND_MS,
    maxDistance: 24,
    // The capsule's height to the finger, as the plain button's: the view takes the same slop (iOS routes the touch
    // by it).
    hitSlop: INSET,
    onBegin: () => {
      "worklet";
      held.value = false;
      pressed.value = reducedMotion ? 1 : withTiming(1, PRESS_IN);
      // Linear, as time passes, and only once the touch has lasted past a tap: it still closes when the hold lands.
      ring.value = withDelay(
        RING_DELAY_MS,
        withTiming(1, { duration: HOLD_SEND_MS - RING_DELAY_MS, easing: Easing.linear }),
      );
    },
    onActivate: () => {
      "worklet";
      held.value = true;
      ring.value = withTiming(0, { duration: 200, easing: EASE_OUT });
      scheduleOnRN(holdNow);
    },
    onFinalize: () => {
      "worklet";
      pressed.value = reducedMotion ? 0 : withTiming(0, PRESS_OUT);
      if (held.value) return;
      cancelAnimation(ring);
      ring.value = withTiming(0, { duration: 150, easing: EASE_OUT });
    },
  });
  const tap = useTapGesture({
    maxDuration: HOLD_SEND_MS,
    maxDistance: 24,
    hitSlop: INSET,
    onDeactivate: (e) => {
      "worklet";
      if (!e.canceled && !held.value) scheduleOnRN(onPress);
    },
  });
  const gesture = useExclusiveGestures(longPress, tap);
  const feedback = useAnimatedStyle(() => {
    if (ANDROID) return { opacity: pressed.value * 0.12 };
    if (reducedMotion) return { opacity: 1 - pressed.value * 0.15 };
    return { transform: [{ scale: 1 - 0.1 * pressed.value }] };
  });
  return (
    <>
      {ANDROID ? (
        <HoldRing ring={ring} track={colors.line2} ink={fill} />
      ) : (
        <Canvas style={styles.ring} pointerEvents="none">
          <Group origin={vec(RING / 2, RING / 2)} transform={[{ rotate: -Math.PI / 2 }]}>
            <Path path={RING_PATH} style="stroke" strokeWidth={2} color={colors.line2} opacity={trackOpacity} />
            <Path
              path={RING_PATH}
              style="stroke"
              strokeWidth={2.5}
              strokeCap="round"
              color={fill}
              start={0}
              end={ring}
            />
          </Group>
        </Canvas>
      )}
      <GestureDetector gesture={gesture}>
        <Animated.View
          accessible
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityHint={holdHint}
          accessibilityActions={[{ name: "activate" }, { name: "longpress", label: holdHint }]}
          onAccessibilityAction={(e) => {
            if (e.nativeEvent.actionName === "activate") onPress();
            if (e.nativeEvent.actionName === "longpress") holdNow();
          }}
          hitSlop={INSET}
          style={[styles.send, { backgroundColor: fill }, !ANDROID && feedback]}
        >
          {ANDROID ? (
            <Animated.View
              pointerEvents="none"
              style={[StyleSheet.absoluteFill, { backgroundColor: onFill }, feedback]}
            />
          ) : null}
          {children}
        </Animated.View>
      </GestureDetector>
    </>
  );
}

/**
 * The field's text: one line is exactly the send button's height, so text, "+" and send share a center
 * line. iOS draws a multiline field's `lineHeight` from the top (the text sits low), so there the line
 * keeps the font's own height and the padding centers it; Android centers it itself.
 */
const body = systemText("body");
/** The field's padding over and under its words on iOS: one line of them (about 21) in the round buttons' 36. */
const IOS_PAD_V = 7;
const inputText: TextStyle = {
  flex: 1,
  minWidth: 0,
  minHeight: SEND,
  maxHeight: 140,
  fontSize: body.fontSize,
  fontWeight: body.fontWeight,
  letterSpacing: body.letterSpacing,
  paddingHorizontal: 0,
  ...Platform.select<TextStyle>({
    ios: { paddingTop: IOS_PAD_V, paddingBottom: IOS_PAD_V },
    // The one line centered in the send button's height: the field is exactly as tall.
    default: {
      lineHeight: body.lineHeight,
      paddingTop: (SEND - (body.lineHeight ?? SEND)) / 2,
      paddingBottom: (SEND - (body.lineHeight ?? SEND)) / 2,
      textAlignVertical: "center",
      includeFontPadding: false,
    },
  }),
};

/**
 * One line of the field on iOS at the system's text size: the body's line (the font's size and a fifth, as SF draws
 * it) and the padding over and under it, never under the send button's height.
 */
const oneLineIos = (fontScale: number) =>
  Math.max(SEND, Math.ceil((body.fontSize ?? 17) * fontScale * 1.2) + IOS_PAD_V * 2);

/**
 * What an empty field says: its whole hint ("Mensagem para Luma") where it fits the one line, else the short one
 * (`hintWords`). It finds out by laying the whole one out unseen in the same room, and says so by itself: the field, a
 * large part of the screen, is never drawn again for it.
 */
function FieldHint({
  whole,
  short,
  large,
  color,
}: {
  whole: string;
  short: string | null;
  large: boolean;
  color: string;
}) {
  const [measured, setMeasured] = useState<{ hint: string; fits: boolean } | null>(null);
  const fits = measured?.hint === whole ? measured.fits : hintFits(whole);
  const words = hintWords(whole, short, { large, fits });
  return (
    <View
      style={styles.placeholder}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <RNText
        numberOfLines={1}
        adjustsFontSizeToFit={words !== whole}
        minimumFontScale={0.65}
        style={[placeholderText, { color }]}
      >
        {words}
      </RNText>
      {short !== null && !large && fits !== false ? (
        <RNText
          numberOfLines={2}
          onTextLayout={(event) => {
            const now = noteHint(whole, event.nativeEvent.lines.length);
            if (now !== fits) setMeasured({ hint: whole, fits: now });
          }}
          style={[placeholderText, styles.hintRoom]}
        >
          {whole}
        </RNText>
      ) : null}
    </View>
  );
}

/** The placeholder's words, as the field's own text sits on its first line. */
const placeholderText: TextStyle = {
  fontSize: body.fontSize,
  fontWeight: body.fontWeight,
  letterSpacing: body.letterSpacing,
  ...Platform.select<TextStyle>({ android: { lineHeight: body.lineHeight, includeFontPadding: false } }),
};

const styles = StyleSheet.create({
  // Why the words can't go, then the way out after them, or under them when it doesn't fit.
  tooLong: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: 12,
    rowGap: 4,
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  // Android: the line and "Enviar como arquivo" on one middle line, the latter in its 48dp box.
  tooLongCentered: { alignItems: "center" },
  glassAlert: { paddingTop: 8, marginBottom: 4 },
  guides: { marginBottom: 4 },
  asFile: { paddingVertical: AS_FILE_PAD },
  tooLongAct: { textDecorationLine: "underline" },
  measure: { position: "absolute", top: 0, opacity: 0 },
  // The whole hint laid out unseen in the shown one's room: a second line says it doesn't fit (`noteHint`).
  hintRoom: { position: "absolute", top: 0, left: 0, right: 0, opacity: 0 },
  // With flex: 1, Yoga can reuse wideInput's full width after sending or deleting a multiline draft.
  // Reset the width before growing into the space between the buttons.
  inputBox: { width: 0, flexGrow: 1, minWidth: 0 },
  wideInput: { width: "100%", paddingHorizontal: FIELD_GAP },
  spacer: { flex: 1 },
  // The field's whole width: a quote, or its files' cards as far from its top as from its side (`COMPOSER_FILE_RADIUS`).
  ownRow: { width: "100%" },
  trayHints: { ...StyleSheet.absoluteFill, justifyContent: "center" },
  inputFill: { flex: 0, width: "100%" },
  // Over the empty field's one line, centered on it.
  pasteAnchor: { position: "absolute", width: 0, height: 0 },
  placeholder: { ...StyleSheet.absoluteFill, justifyContent: "center" },
  // To the screen edges (past the composer's own inset), so on a narrow phone the last buttons scroll in instead of
  // being cut at the padding. Two points over the top too: the bar's outline is drawn outside it, and the scroll view
  // clips what overflows its content, so the ring was cut along the bar's top edge; the bar itself stays put.
  formatBleed: { marginHorizontal: -10, marginTop: -2 },
  formatRow: { paddingHorizontal: 10, paddingTop: 2, paddingBottom: 8 },
  // The buttons and 4 around them: 44 on iOS, 48 on Android.
  format: {
    flexDirection: "row",
    height: FORMAT_BUTTON + 8,
    padding: 4,
    gap: FORMAT_GAP,
    borderRadius: (FORMAT_BUTTON + 8) / 2,
  },
  formatButton: { width: FORMAT_BUTTON, height: FORMAT_BUTTON, borderRadius: FORMAT_BUTTON / 2 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  // Not clipped to its box (`Glass` clips by default): the shadow the system draws around its glass is what sets the
  // capsule off a plain page.
  fieldGlass: {
    ...StyleSheet.absoluteFill,
    pointerEvents: "none",
    borderCurve: "continuous",
    overflow: "visible",
  },
  capsule: { borderRadius: FIELD / 2, borderCurve: "continuous" },
  // The composer's whole width. Its height grows with the words, from the one line's.
  field: {
    minHeight: FIELD,
    flexDirection: "row",
    // A quote and the files take a line of their own over the words (`ownRow`).
    flexWrap: "wrap",
    alignItems: "flex-end",
    gap: FIELD_GAP,
    paddingVertical: INSET,
  },
  // A take's row above the field: the field's capsule at its one-line height, its controls INSET from every edge.
  bar: {
    marginBottom: 8,
    height: FIELD,
    borderRadius: FIELD / 2,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: INSET,
  },
  barLine: { flex: 1, flexDirection: "row", alignItems: "center" },
  sendBox: { width: SEND, height: SEND },
  // Around the button, 4 past it on every side.
  ring: { position: "absolute", left: (SEND - RING) / 2, top: (SEND - RING) / 2, width: RING, height: RING },
  // Above the overlay: the finger that holds it stays on the same button while the field changes.
  micBox: { position: "absolute", end: INSET, bottom: INSET, width: SEND, height: SEND, zIndex: 2 },
  // Android: the press's ripple stays in the circle.
  send: { width: SEND, height: SEND, borderRadius: SEND / 2, ...(ANDROID ? { overflow: "hidden" as const } : null) },
  media: { width: SEND, height: SEND, borderRadius: SEND / 2 },
  glyph: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
});
