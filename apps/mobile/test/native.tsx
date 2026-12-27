/**
 * What the app takes from the phone, as plain HTML a test can read: the stand-ins behind `render.tsx`, which is what a
 * test imports. Each keeps what a person gets (role, name, state, press) and drops how it looks. What the app imports and
 * has no stand-in here throws, named, once a screen uses it: give it one then.
 */
import { mock } from "bun:test";
import { readFileSync } from "node:fs";
import { plugin } from "bun";
import { resolveHref } from "expo-router/build/link/href";
import type { ComponentType, ReactNode, RefObject } from "react";
import app from "../package.json";
import { m4a } from "./m4a";

// biome-ignore lint/suspicious/noExplicitAny: a native component takes whatever the app hands it
type Any = any;
type Props = Record<string, Any>;

// Metro gives the app and the shared packages one copy of each of these (`SINGLETONS`, metro.config.js); here the copy
// is the one React DOM and the web's fakes use.
const React: typeof import("react") = await import(Bun.resolveSync("react", `${import.meta.dir}/../../../packages/ui`));
mock.module("react", () => ({ ...React, default: React }));
const query = await import(Bun.resolveSync("@tanstack/react-query", `${import.meta.dir}/../../web`));
mock.module("@tanstack/react-query", () => ({ ...query }));

// A picture the app carries is only its address.
plugin({
  name: "phone-assets",
  setup(build) {
    build.onLoad({ filter: /apps\/mobile\/assets\/.*\.(png|jpg)$/ }, ({ path }) => ({
      contents: `export default ${JSON.stringify(path)}`,
      loader: "js",
    }));
  },
});

const {
  createElement: h,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} = React;

/** The names the app takes from each module, by its own imports: `{ X }`, a default, and each `X.y` of a `* as X`. */
const taken = new Map<string, Set<string>>();
for (const file of new Bun.Glob("{src,app}/**/*.{ts,tsx}").scanSync(`${import.meta.dir}/..`)) {
  const code = readFileSync(`${import.meta.dir}/../${file}`, "utf8");
  for (const [, clause = "", module = ""] of code.matchAll(/^import (?!type )([^;"]+) from "([^"]+)"/gm)) {
    const names = taken.get(module) ?? new Set();
    taken.set(module, names);
    for (const [, name = ""] of clause.replace(/^[^{]*/, "").matchAll(/(?:\{|,)\s*(?!type )(\w+)/g)) names.add(name);
    const all = /^\* as (\w+)/.exec(clause)?.[1];
    if (all) for (const [, name = ""] of code.matchAll(new RegExp(`\\b${all}\\.(\\w+)`, "g"))) names.add(name);
    else if (!clause.startsWith("{")) names.add("default");
  }
}

/** Puts these parts in a module's place. The rest of what the app takes from it can be imported, and throws when used. */
function standIn(module: string, parts: () => Props = () => ({})) {
  const lacking = [...(taken.get(module) ?? [])].map((name) => {
    function fail(): never {
      throw new Error(`${module}: "${name}" has no stand-in. Add one to apps/mobile/test/native.tsx`);
    }
    return [name, new Proxy(fail, { get: (_, key) => (typeof key === "symbol" ? undefined : fail()) })];
  });
  mock.module(module, () => ({ ...Object.fromEntries(lacking), ...parts() }));
}

for (const name of Object.keys(app.dependencies))
  if (/^(expo-|react-native-|@livekit\/react-native)/.test(name)) standIn(name);

/** A stand-in with these parts; asking it for another one throws, named. */
const only = (name: string, parts: Props): Props =>
  new Proxy(parts, {
    get(_, key) {
      if (key in parts || typeof key === "symbol" || key === "then" || key === "toJSON") return parts[key as string];
      throw new Error(`"${name}.${key}" has no stand-in. Add one to apps/mobile/test/native.tsx`);
    },
  });

/** What only draws or moves (a path, an animation's settings): any call or property gives itself back. */
const inert: Any = new Proxy(function inert() {}, {
  get: (_, key) => (key === Symbol.toPrimitive ? () => 0 : key === "then" ? undefined : inert),
  apply: () => inert,
  construct: () => inert,
});
const inertAll = (names: string[]) => Object.fromEntries(names.map((name) => [name, inert]));
const nothing = () => null;
const noop = () => {};

// ---------------------------------------------------------------- what the phone did, for the test to read

/** The screens opened, the links followed, what was copied, shared, said aloud: what left the app, in order. */
export const phone = {
  opened: [] as unknown[],
  links: [] as string[],
  /** What a provider's sign-in page does with the person: the link it comes back by, or null for one they close. */
  signInPage: (async () => null) as (url: string) => Promise<string | null>,
  /** A text the system may show in its preview of the copy, or `secret`, one it may not. */
  copied: [] as (string | { secret: string })[],
  /** What went to the system's share sheet, by address. */
  shared: [] as string[],
  /** The system refuses to copy. */
  refusesCopy: false,
  said: [] as string[],
  /** It vibrates over and over until told to stop. */
  vibrating: false,
  back: 0,
  /** How many views keep the screen on. */
  awake: 0,
  noSheets: false,
  /** What the system's files picker hands over: none, the person closed it. */
  picks: [] as { uri: string; name: string; size?: number }[],
  /** The window's width: a phone's held upright; a large screen's shows two panes. */
  width: 390,
  height: 844,
  /** The system's text size, 1 at its default. */
  fontScale: 1,
  /** The screen's address parameters (`useLocalSearchParams`). */
  params: {} as Record<string, string>,
};

/** What the phone tells the app as it happens, by name: a listener a test calls with `tell`. */
const heard = new Map<string, Set<(what?: unknown) => void>>();
export const hear = (event: string, run: (what?: unknown) => void) => {
  const all = heard.get(event) ?? new Set();
  heard.set(event, all.add(run));
  return { remove: () => void all.delete(run) };
};
export const tell = (event: string, what?: unknown) => {
  for (const run of [...(heard.get(event) ?? [])]) run(what);
};
/**
 * The app in front ("active") or not, this screen on top or under another one, or only peeked at, the keyboard up, and
 * the path of the screen on top.
 */
export const now = { app: "active", focused: true, peeking: false, keyboard: false, path: "/" };
export const goTo = (next: Partial<typeof now>) => {
  const { app } = now;
  Object.assign(now, next);
  if (now.app !== app) tell("app", now.app);
  tell("screen");
};
/** The keyboard starts down: it says it is gone (`tell("keyboardDidHide")`) once its slide ends. */
const hideKeyboard = () => {
  now.keyboard = false;
};

interface SystemAlert {
  title: string;
  text?: string | undefined;
  buttons: { text?: string; style?: string; onPress?: (typed?: string) => void }[];
  /** `Alert.prompt`: it takes a line of text, handed to the button pressed. */
  field?: boolean;
}
/** The alerts up: one that comes over another leaves it to answer after. */
let alerts: SystemAlert[] = [];
const alertChanged = new Set<() => void>();
const setAlerts = (next: SystemAlert[]) => {
  alerts = next;
  for (const tell of alertChanged) tell();
};

/** The system's alert, over the screen until a button is pressed. */
export function SystemAlerts() {
  const shown = useSyncExternalStore(
    (tell) => {
      alertChanged.add(tell);
      return () => void alertChanged.delete(tell);
    },
    () => alerts.at(-1),
  );
  const typed = useRef("");
  if (!shown) return null;
  const buttons = shown.buttons.length ? shown.buttons : [{ text: "OK" }];
  return (
    <div role="alertdialog" aria-label={shown.title}>
      <p>{shown.text}</p>
      {shown.field ? <input aria-label={shown.title} onChange={(e) => (typed.current = e.target.value)} /> : null}
      {buttons.map((b) => (
        <button
          key={b.text}
          type="button"
          onClick={() => {
            setAlerts(alerts.filter((other) => other !== shown));
            b.onPress?.(shown.field ? typed.current : undefined);
          }}
        >
          {b.text}
        </button>
      ))}
    </div>
  );
}

export function resetPhone() {
  Object.assign(phone, {
    opened: [],
    links: [],
    signInPage: async () => null,
    copied: [],
    shared: [],
    refusesCopy: false,
    said: [],
    vibrating: false,
    back: 0,
    noSheets: false,
    picks: [],
    width: 390,
    height: 844,
    fontScale: 1,
    params: {},
  });
  Object.assign(session, { asked: [], answer: null });
  Object.assign(audio, {
    log: [],
    asks: 0,
    allowed: false,
    broken: false,
    joins: true,
    silent: false,
    opens: null,
    reads: null,
    on: false,
    ms: 3000,
    at: 0,
  });
  Object.assign(chatList, { gap: 0, ready: true, moves: [], props: {}, firstEnd: 0 });
  Object.assign(now, { app: "active", focused: true, peeking: false, keyboard: false, path: "/" });
  keyboard.height.set(0);
  keyboard.progress.set(0);
  scrolled.length = 0;
  setAlerts([]);
}

// ---------------------------------------------------------------- views

const ROLES: Record<string, string> = { header: "heading", image: "img", adjustable: "slider", none: "presentation" };

/** A native view's accessibility as the page's: what a screen reader is told is what a test finds. */
/** Moved past any screen's side. */
const farOff = ({ transform }: Props) =>
  Array.isArray(transform) && transform.some((step) => Math.abs(step?.translateX ?? 0) >= 5000);
function aria(p: Props): Props {
  const state = { ...p.accessibilityState };
  const role = p.role ?? p.accessibilityRole;
  const style = flatten(p.style);
  return {
    // Not drawn or off the screen, its state kept: `words`, `field` and Testing Library's queries pass over it.
    ...(style.display === "none" || farOff(style) ? { hidden: true, style: { display: "none" } } : {}),
    // No finger reaches it, nor anything in it (`isOff`, render.tsx).
    "data-untouchable": (p.pointerEvents ?? style.pointerEvents) === "none" ? "" : undefined,
    // A mark that loops by itself: "running", or "paused" where it is.
    "data-loops": style.animationName ? style.animationPlayState : undefined,
    role: role && (ROLES[role] ?? role),
    id: p.nativeID ?? p.id,
    "data-testid": p.testID,
    "aria-label": p["aria-label"] ?? p.accessibilityLabel,
    "aria-describedby": undefined,
    "aria-description": p.accessibilityHint,
    "aria-valuetext": p.accessibilityValue?.text,
    "aria-hidden":
      p["aria-hidden"] || p.accessibilityElementsHidden || p.importantForAccessibility === "no-hide-descendants"
        ? true
        : undefined,
    // Kept from a screen reader on both systems: each has its own prop, and `aria-hidden` above takes either.
    "data-unread":
      p["aria-hidden"] || (p.accessibilityElementsHidden && p.importantForAccessibility === "no-hide-descendants")
        ? ""
        : undefined,
    // As React Native says it: the `disabled` prop over the state.
    "aria-disabled": (p.disabled ?? p["aria-disabled"] ?? state.disabled) ? true : undefined,
    "aria-checked": p["aria-checked"] ?? state.checked,
    "aria-selected": p["aria-selected"] ?? state.selected,
    "aria-expanded": p["aria-expanded"] ?? state.expanded,
    "aria-busy": p["aria-busy"] ?? state.busy,
    "aria-live": p.accessibilityLiveRegion === "none" ? undefined : p.accessibilityLiveRegion,
  };
}

/** The time a finger's own events carry (ms): a busy phone hears them later, all at once (`press`'s `rests`). */
export const finger = { time: 0 };
/** A finger's event, this far across and down the page. */
const press = (x = 0, y = 0) => ({
  nativeEvent: { locationX: 0, locationY: 0, pageX: x, pageY: y, timestamp: finger.time },
  stopPropagation: noop,
  preventDefault: noop,
});

/**
 * Where a view stands and how tall it is each time the app measures it, where a test says so. Any other is 44 tall at
 * the window's top, and nowhere in the list around it.
 */
export const places = new WeakMap<Element, () => readonly [y: number, height: number]>();
const native = (el: HTMLElement | null) =>
  el &&
  Object.assign(el, {
    measure: noop,
    measureInWindow: (where: (x: number, y: number, w: number, h: number) => void) => {
      const [y, height] = places.get(el)?.() ?? [0, 44];
      where(0, y, 44, height);
    },
    measureLayout: (_in: unknown, where: (x: number, y: number, w: number, h: number) => void) => {
      const at = places.get(el)?.();
      if (at) where(0, at[0], 44, at[1]);
    },
    getInnerViewRef: () => el,
    setNativeProps: noop,
    scrollToEnd: noop,
    scrollToOffset: noop,
    scrollToIndex: noop,
    scrollResponderScrollTo: noop,
    reportContentInset: noop,
    getScrollableNode: () => el,
    flashScrollIndicators: noop,
  });

/** What the app gave each view it drew: its style, its `onLayout` (a test says the sizes). */
export const given = new WeakMap<Element, Props>();
function useNative(ref: Any, p: Props) {
  const own = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => void (own.current && given.set(own.current, p)));
  useImperativeHandle(ref, () => native(own.current) as HTMLElement);
  return own as Any;
}

/** The actions a screen reader offers on an element (`accessibilityActions`): its rotor on iOS. */
export const spokenActions = new WeakMap<Element, { labels: string[]; run: (label: string) => void }>();
function useSpokenActions(own: RefObject<Any>, p: Props) {
  useEffect(() => {
    const actions: { name: string; label?: string }[] = p.accessibilityActions ?? [];
    spokenActions.set(own.current, {
      labels: actions.map((a) => a.label ?? a.name),
      run: (label) => {
        const action = actions.find((a) => (a.label ?? a.name) === label);
        if (action && !p.disabled) p.onAccessibilityAction?.({ nativeEvent: { actionName: action.name } });
      },
    });
  });
}

function View({ ref, children, ...p }: Props) {
  const bare = [children].flat().find((c) => (typeof c === "string" && c !== "") || typeof c === "number");
  if (bare !== undefined) throw new Error(`words in a View, which draws none: put "${bare}" in a Text`);
  const own = useNative(ref, p);
  useSpokenActions(own, p);
  // A part pressed by a gesture (a toast's Undo) says so to screen readers: their double tap is its press here.
  const activates = p.accessibilityActions?.some((a: { name: string }) => a.name === "activate");
  const activate = () => p.onAccessibilityAction({ nativeEvent: { actionName: "activate" } });
  // Laid out once, as wide as the window: a part that waits to be measured draws then. One that fills its parent is as
  // tall as the window too (so is one that only fills a row's width: `flex` alone doesn't tell them apart); any other has
  // no height, so nothing that measures its own text takes it for a long one.
  useEffect(() => {
    const height = flatten(p.style).flex ? WINDOW.height : 0;
    p.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: WINDOW.width, height } } });
  }, []);
  return (
    // biome-ignore lint: the stand-in of a native view, whose role is the app's own
    <div ref={own} {...aria(p)} onTouchStart={p.onTouchStart} onClick={activates ? activate : undefined}>
      {children}
    </div>
  );
}

function Text({ ref, children, onPress, ...p }: Props) {
  // The innermost thing pressed takes the finger: a link's press never reaches the button it stands in.
  const pressed = (e: Any) => {
    e.stopPropagation();
    onPress(press(e.clientX, e.clientY));
  };
  return (
    // biome-ignore lint: the stand-in of a native text, pressable or not
    <span
      ref={useNative(ref, p)}
      {...aria(p)}
      data-selectable={p.selectable ? "" : undefined}
      onTouchStart={onPress ? () => p.onResponderGrant?.(press()) : undefined}
      onClick={onPress && !p.disabled ? pressed : undefined}
    >
      {children}
    </span>
  );
}

/**
 * The finger's landing, lifting, press and long press, each as the page's own event. Off, none of them runs: that is the
 * `disabled` prop alone, so one only said to be off (`accessibilityState`) throws, named: a finger still presses it.
 */
function Pressable({ ref, children, onPress, onPressIn, onPressOut, onLongPress, ...given }: Props) {
  const p: Props = typeof given.style === "function" ? { ...given, style: given.style({ pressed: false }) } : given;
  const own = useNative(ref, p);
  const saidOff = p["aria-disabled"] ?? p.accessibilityState?.disabled;
  if (saidOff && p.disabled == null && (onPress || onPressIn || onLongPress))
    throw new Error(`"${p["aria-label"] ?? p.accessibilityLabel}" is said to be off and can be pressed: set disabled`);
  const finger = (run?: (e: unknown) => void) => (e: MouseEvent | { stopPropagation: () => void }) => {
    e.stopPropagation();
    const { clientX, clientY } = e as MouseEvent;
    if (!p.disabled) run?.(press(clientX, clientY));
  };
  useSpokenActions(own, p);
  return (
    // biome-ignore lint: the stand-in of a native button, whose role is the app's own
    <div
      ref={own}
      {...aria(p)}
      onTouchStart={p.onTouchStart ? () => p.onTouchStart(press()) : undefined}
      onMouseDown={finger(onPressIn)}
      onMouseUp={finger(onPressOut)}
      onClick={finger(onPress)}
      onContextMenu={finger(onLongPress)}
    >
      {typeof children === "function" ? children({ pressed: false }) : children}
    </div>
  );
}

function TextInput({ ref, value, defaultValue, onChangeText, onSubmitEditing, editable = true, ...p }: Props) {
  const own = useRef<Any>(null);
  useImperativeHandle(ref, () =>
    Object.assign(native(own.current) as object, {
      isFocused: () => own.current === document.activeElement,
      clear: () => onChangeText?.(""),
      setSelection: noop,
    }),
  );
  const shared = {
    ...aria(p),
    ref: own,
    value,
    defaultValue,
    placeholder: p.placeholder,
    maxLength: p.maxLength,
    autoFocus: p.autoFocus,
    disabled: !editable,
    onChange: (e: Any) => onChangeText?.(e.target.value),
    onFocus: () => {
      lastField = own.current;
      p.onFocus?.(press());
    },
    onBlur: () => p.onBlur?.(press()),
    onKeyDown: (e: Any) => {
      if (e.key === "Enter") onSubmitEditing?.({ nativeEvent: { text: e.target.value } });
    },
  };
  return p.multiline ? <textarea {...shared} /> : <input type={p.secureTextEntry ? "password" : "text"} {...shared} />;
}

function ScrollView({ children, refreshControl, stickyHeaderIndices: _s, ...p }: Props) {
  return (
    <View {...p}>
      {refreshControl}
      <ScrollView.Context.Provider value={{ horizontal: Boolean(p.horizontal) }}>
        {children}
      </ScrollView.Context.Provider>
    </View>
  );
}
/** What React Native's own says to what stands in it. */
ScrollView.Context = React.createContext<{ horizontal: boolean } | null>(null);

const part = (value: Any) => (typeof value === "function" ? h(value) : (value ?? null));

function FlatList({ data, renderItem, keyExtractor, ItemSeparatorComponent: _i, ...p }: Props) {
  const items: unknown[] = [...(data ?? [])];
  return (
    <ScrollView {...p}>
      {part(p.ListHeaderComponent)}
      {items.length === 0 ? part(p.ListEmptyComponent) : null}
      {items.map((item, index) => (
        <React.Fragment key={keyExtractor?.(item, index) ?? (item as Props).key ?? index}>
          {renderItem({ item, index, separators: {}, extraData: p.extraData })}
        </React.Fragment>
      ))}
      {part(p.ListFooterComponent)}
    </ScrollView>
  );
}

/** How a view looks now, what moves it included. */
export const styleOf = (el: Element): Props => {
  const { style } = given.get(el) ?? {};
  const all = flatten(style);
  return Object.assign({}, all, ...Object.getOwnPropertySymbols(all).map((key) => all[key as never]()));
};
const flatten = (style: Any): Props =>
  Array.isArray(style) ? Object.assign({}, ...style.map(flatten)) : style && typeof style === "object" ? style : {};

/** Less motion is asked of the phone, so nothing plays in a test unless it says otherwise. */
export const motion = { less: true };
/** A pull down the list on screen, which asks for it again: the system's control, or the list's own (`useBouncePull`). */
let refresh: (() => void) | null = null;
export const pullDown = () => {
  if (refresh) return refresh();
  if (scrollHears.size === 0) throw new Error("nothing on screen reads its list again on a pull");
  // Well past any header: a finger takes the list, brings it down and lets it go.
  const down = { x: 0, y: -600 };
  scroll({ eventName: "onScrollBeginDrag", contentOffset: { x: 0, y: 0 } });
  scroll({ eventName: "onScroll", contentOffset: down });
  scroll({ eventName: "onScrollEndDrag", contentOffset: down, targetContentOffset: down });
};

const WINDOW = {
  get width() {
    return phone.width;
  },
  get height() {
    return phone.height;
  },
  scale: 3,
  get fontScale() {
    return phone.fontScale;
  },
};
const listener = () => ({ remove: noop });
/** Who hears Android's Back, the last to ask first. */
const backs: (() => boolean | null | undefined)[] = [];
/** Android's Back pressed; false: nobody took it. */
export const pressBack = () => [...backs].reverse().some((hears) => hears());

const system = only("Platform", {
  OS: "ios",
  Version: "26.0",
  isPad: false,
  isTV: false,
  constants: {},
  select(o: Props) {
    return o[this.OS as string] !== undefined ? o[this.OS as string] : (o.native ?? o.default);
  },
});

standIn("react-native", () => ({
  View,
  Text,
  Pressable,
  TextInput,
  ScrollView,
  FlatList,
  KeyboardAvoidingView: View,
  RefreshControl: ({ onRefresh }: Props) => {
    useEffect(() => {
      refresh = onRefresh;
      return () => {
        refresh = null;
      };
    });
    return null;
  },
  ActivityIndicator: (p: Props) => <div {...aria(p)} role="progressbar" />,
  Image: (p: Props) => <div {...aria(p)} role={p.accessibilityLabel ? "img" : undefined} />,
  Modal: ({ visible = true, children, ...p }: Props) =>
    visible ? (
      <div {...aria(p)} role="dialog">
        {children}
      </div>
    ) : null,
  StyleSheet: only("StyleSheet", {
    create: (styles: unknown) => styles,
    flatten,
    hairlineWidth: 0.33,
    absoluteFill: {},
  }),
  Platform: system,
  Alert: {
    alert: (title: string, text?: string, buttons: SystemAlert["buttons"] = []) =>
      setAlerts([...alerts, { title, text, buttons }]),
    prompt: (title: string, text?: string, buttons: SystemAlert["buttons"] = []) =>
      setAlerts([...alerts, { title, text, buttons, field: true }]),
  },
  Linking: only("Linking", {
    openURL: async (url: string) => void phone.links.push(url),
    openSettings: async () => void phone.links.push("settings"),
    getInitialURL: async () => null,
    addEventListener: listener,
  }),
  Share: { share: async (what: unknown) => void phone.opened.push(what) },
  findNodeHandle: () => 1,
  Vibration: only("Vibration", {
    vibrate: (_pattern: number | number[], repeat = false) => {
      phone.vibrating = repeat;
    },
    cancel: () => {
      phone.vibrating = false;
    },
  }),
  // Closing it leaves the field it was open on.
  Keyboard: only("Keyboard", {
    dismiss: () => {
      hideKeyboard();
      (document.activeElement as HTMLElement | null)?.blur();
    },
    addListener: hear,
    isVisible: () => now.keyboard,
  }),
  AppState: {
    get currentState() {
      return now.app;
    },
    addEventListener: (_change: string, run: (state?: unknown) => void) => hear("app", run),
  },
  AccessibilityInfo: only("AccessibilityInfo", {
    announceForAccessibility: (text: string) => void phone.said.push(text),
    isReduceMotionEnabled: async () => motion.less,
    isScreenReaderEnabled: async () => false,
    isReduceTransparencyEnabled: async () => false,
    isDarkerSystemColorsEnabled: async () => false,
    isHighTextContrastEnabled: async () => false,
    getRecommendedTimeoutMillis: async (ms: number) => ms,
    addEventListener: hear,
    sendAccessibilityEvent: (to: HTMLElement, what: string) => void phone.said.push(`${what}: ${to.textContent}`),
  }),
  BackHandler: {
    addEventListener: (_event: string, hears: (typeof backs)[number]) => {
      backs.push(hears);
      return { remove: () => void (backs.includes(hears) && backs.splice(backs.indexOf(hears), 1)) };
    },
    exitApp: noop,
  },
  Dimensions: only("Dimensions", { get: () => WINDOW, addEventListener: listener }),
  PixelRatio: only("PixelRatio", {
    get: () => 3,
    roundToNearestPixel: (n: number) => n,
  }),
  Appearance: { getColorScheme: () => "light", setColorScheme: noop, addChangeListener: listener },
  I18nManager: { isRTL: false },
  useWindowDimensions: () => WINDOW,
  useColorScheme: () => "light",
  processColor: (c: unknown) => c,
}));

// ---------------------------------------------------------------- navigation

type Href = string | { pathname: string; params?: Record<string, string | number | null | undefined> };
/** What `Stacked` holds over its first screen, the top one last, and how it draws them; none: a screen on its own. */
let over: Href[] = [];
let stack: ((over: Href[]) => void) | null = null;
/** Its first screens are up. */
let up = true;
/** The routes `Stacked` draws. */
let routes: string[] = [];
const put = (next: Href[]) => {
  if (!stack) return;
  over = next;
  stack(over);
};

/** What holds a screen with something not saved (`usePreventRemove`), `at` its place in the stack (0, the first). */
interface Hold {
  at: number;
  ask: (leaving: { repeat: () => void }) => void;
}
const holds = new Set<Hold>();
/** Takes the screens from this place up down, once each of them that is held lets go: any way out asks them. */
const leaving = (from: number, go: () => void, freed = new Set<Hold>()) => {
  const held = [...holds].filter((hold) => hold.at >= from && !freed.has(hold));
  if (!held.length) return go();
  for (const hold of held) hold.ask({ repeat: () => leaving(from, go, freed.add(hold)) });
};
const open = (to: Href, under: Href[]) => {
  phone.opened.push(to);
  put([...under, to]);
};
/** Back, by the bar's button or the edge's swipe. */
export const back = (screens = 1) =>
  leaving(over.length - screens + 1, () => {
    phone.back++;
    put(over.slice(0, -screens));
  });
const replace = (to: Href) => leaving(over.length, () => open(to, over.slice(0, -1)));
/**
 * Down to the last screen of this link's route, which gets its parameters. One the stack doesn't hold takes the top
 * one's place; one the test doesn't draw is a tab's root, under them all.
 */
const dismissTo = (to: Href) => {
  const routeOf = (link: Href) => routed(link, routes)?.route ?? pathOf(link);
  const at = over.findLastIndex((held) => routeOf(held) === routeOf(to));
  if (at < 0 && routed(to, routes)) return replace(to);
  leaving(at < 0 ? 0 : at + 2, () => open(to, over.slice(0, Math.max(at, 0))));
};

/** A screen in `Stacked`: its place, whether it is the one on top, and its own address parameters. */
const Placed = React.createContext<{ at: number; top: boolean; params?: Record<string, string> } | null>(null);
const useOnTop = () => React.useContext(Placed)?.top ?? true;
const useParams = () => {
  const first = useSyncExternalStore(
    (changed) => hear("params", changed).remove,
    () => phone.params,
  );
  return React.useContext(Placed)?.params ?? first;
};
/** Changes the parameters of the screen on top, those of its path too. */
const setParams = (params: Record<string, string | undefined>) => {
  const top = over.at(-1);
  if (top) {
    const is = routed(top, routes);
    const now = is?.params ?? Object.fromEntries(new URLSearchParams(resolveHref(top).split("?")[1]));
    const next: Record<string, string> = JSON.parse(JSON.stringify({ ...now, ...params }));
    return put([...over.slice(0, -1), { pathname: is?.route ?? pathOf(top), params: next }]);
  }
  phone.params = JSON.parse(JSON.stringify({ ...phone.params, ...params }));
  tell("params");
};
const pathOf = (to: Href) => resolveHref(to).split("?")[0] as string;
/** The route of `routes` a link opens, and what it reads from the link: its path's parts and the query, as text. */
function routed(to: Href, routes: string[]) {
  const [path = "", query] = resolveHref(to).split("?");
  for (const route of routes.toSorted((a, b) => Number(a.includes("[")) - Number(b.includes("[")))) {
    const names = [...route.matchAll(/\[(\w+)\]/g)].map((m) => m[1] as string);
    const parts = new RegExp(`^${route.replace(/\[\w+\]/g, "([^/]+)")}$`).exec(path)?.slice(1);
    if (!parts) continue;
    const params = Object.fromEntries(new URLSearchParams(query));
    for (const [i, name] of names.entries()) params[name] = decodeURIComponent(parts[i] as string);
    return { route, params };
  }
}
/**
 * A flow's screens as the phone stacks them: what one pushes covers it, its state kept, and back uncovers it. `screens`:
 * each by its route's path; one that isn't there is only told (`phone.opened`). `starts`: the app starts with these
 * over the first, and its router says that nothing can be dismissed until they are up.
 */
export function Stacked({
  first,
  screens,
  starts = [],
}: {
  first: ReactNode;
  screens: Record<string, ComponentType>;
  starts?: Href[];
}) {
  const [links, setLinks] = useState(starts);
  useLayoutEffect(() => {
    stack = setLinks;
    routes = Object.keys(screens);
    over = starts;
    up = starts.length === 0;
    return () => {
      stack = null;
      routes = [];
      over = [];
    };
  }, []);
  useEffect(() => {
    up = true;
  }, []);
  const drawn = links.flatMap((to, i) => {
    const { route, params } = routed(to, Object.keys(screens)) ?? {};
    const Screen = route && screens[route];
    return Screen ? [{ key: `${i} ${route}`, at: i + 1, params, ui: <Screen /> }] : [];
  });
  return [{ key: "first", at: 0, ui: first }, ...drawn].map(({ key, ui, ...place }, i) => (
    <Placed key={key} value={{ ...place, top: i === drawn.length }}>
      <div hidden={i < drawn.length}>{ui}</div>
    </Placed>
  ));
}

const router = only("router", {
  push: (to: Href) => open(to, over),
  navigate: (to: Href) => open(to, over),
  replace,
  dismissTo,
  back: () => back(),
  dismiss: (screens = 1) => back(screens),
  dismissAll: () => back(over.length || 1),
  canGoBack: () => true,
  canDismiss: () => up,
  setParams,
});

/** The system's menu: its choices are there once its button is pressed, until one is picked. */
function Menu({ name, disabled, children }: { name: string; disabled?: boolean | undefined; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" aria-label={name} aria-haspopup="menu" disabled={disabled} onClick={() => setOpen(!open)} />
      {open ? (
        // biome-ignore lint: a pick, on any choice in it, closes the menu
        <div role="menu" onClick={() => setOpen(false)}>
          {children}
        </div>
      ) : null}
    </>
  );
}

interface BarItem {
  type: string;
  title?: string;
  label?: string;
  subtitle?: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  onPress?: () => void;
  element?: ReactNode;
  menu?: { items: BarItem[] };
  items?: BarItem[];
}
function BarItems({ items, role }: { items: BarItem[]; role?: string }) {
  return items.map((item, i) => {
    const name = item.accessibilityLabel || item.title || item.label || "";
    const key = `${i} ${name}`;
    if (item.type === "custom") return <React.Fragment key={key}>{item.element}</React.Fragment>;
    if (item.items) return <BarItems key={key} items={item.items} {...(role ? { role } : {})} />;
    if (item.menu)
      return (
        <Menu key={key} name={name} disabled={item.disabled}>
          <BarItems items={item.menu.items} role="menuitem" />
        </Menu>
      );
    return (
      <button key={key} type="button" role={role} disabled={item.disabled} onClick={() => item.onPress?.()}>
        {name}
        {item.subtitle}
      </button>
    );
  });
}
/** A screen's native bar: its title a heading, its items buttons and menus. */
function Bar({ options: o = {} }: { options?: Props }) {
  const slot = (render: Any) => (typeof render === "function" ? render({}) : null);
  return (
    <div data-bar="">
      {slot(o.headerLeft)}
      <BarItems items={o.unstable_headerLeftItems?.({}) ?? []} />
      {o.headerTitle && typeof o.headerTitle === "function" ? slot(o.headerTitle) : o.title ? <h1>{o.title}</h1> : null}
      {slot(o.headerRight)}
      <BarItems items={o.unstable_headerRightItems?.({}) ?? []} />
    </div>
  );
}
const inContext = (name: string) => Object.assign(React.createContext<Any>(undefined), { displayName: name });
let setBar: (options: Props) => void = noop;
/** The bar a screen sets through `navigation.setOptions`. A peek at a screen has none: only what the screen draws. */
export function ScreenBar() {
  const [options, set] = useState<Props>({});
  useEffect(() => {
    setBar = (next) => set((now) => ({ ...now, ...next }));
    return () => {
      setBar = noop;
    };
  }, []);
  return Object.keys(options).length && !now.peeking ? (
    <>
      <Bar options={options} />
      {typeof options.header === "object" ? options.header : null}
      {/* A sheet route's own footer, pinned under what it scrolls. */}
      {options.footer ?? null}
    </>
  ) : null;
}
const navigation = only("navigation", {
  setOptions: (options: Props) => queueMicrotask(() => setBar(options)),
  addListener: (event: string, run: () => void) => hear(event, run).remove,
  dispatch: ({ type }: { type: string }) => {
    if (type !== "DISMISS" && type !== "POP_TO") return;
    phone.back++;
    tell("sheet closed");
  },
  dispatchSync: noop,
  goBack: router.back,
  setParams,
  getParent: () => undefined,
  getState: () => ({ routes: [{ key: "under", name: "under" }], index: 0 }),
  isFocused: () => true,
  canGoBack: () => true,
});
standIn("expo-router", () => ({
  router,
  useRouter: () => router,
  useLocalSearchParams: useParams,
  useGlobalSearchParams: useParams,
  usePathname: () =>
    useSyncExternalStore(
      (changed) => hear("screen", changed).remove,
      () => now.path,
    ),
  useSegments: () => [],
  useRoute: () => ({ key: "screen", name: "screen", params: useParams() }),
  // In `Stacked`, what the system tells one screen alone too: `tell("sheetWillDismiss 1")`, by its place.
  useNavigation: () => {
    const at = React.useContext(Placed)?.at;
    return React.useMemo(() => {
      if (at === undefined) return navigation;
      const addListener = (event: string, run: () => void) => {
        const hears = [hear(event, run), hear(`${event} ${at}`, run)];
        return () => hears.forEach((h) => void h.remove());
      };
      return only("navigation", { ...navigation, addListener });
    }, [at]);
  },
  useRootNavigationState: () => ({ routes: [], index: 0 }),
  useIsFocused: () => {
    const inApp = useSyncExternalStore(
      (changed) => hear("screen", changed).remove,
      () => now.focused,
    );
    return useOnTop() && inApp;
  },
  useIsPreview: () => now.peeking,
  useFocusEffect: (effect: () => (() => void) | undefined) => useEffect(effect, [effect]),
  usePreventRemove: (on: boolean, ask: Hold["ask"]) => {
    const at = React.useContext(Placed)?.at ?? 0;
    // One for the screen's life: drawn again between the question and its answer, it is still the one that let go.
    const own = useRef<Hold>({ at, ask }).current;
    useEffect(() => {
      Object.assign(own, { at, ask });
      if (!on) return;
      holds.add(own);
      return () => void holds.delete(own);
    });
    return useCallback(() => void holds.delete(own), [own]);
  },
  Redirect: ({ href }: Props) => {
    useEffect(() => router.replace(href), [href]);
    return null;
  },
  // Its press is its row's own; its menu's actions are the row's `accessibilityActions` too.
  Link: Object.assign(({ children }: Props) => <>{children}</>, {
    Trigger: ({ children }: Props) => <>{children}</>,
    Preview: nothing,
    Menu: nothing,
    MenuAction: nothing,
  }),
  Stack: Object.assign(({ children }: Props) => <>{children}</>, { Screen: Bar }),
  ThemeProvider: ({ children }: Props) => <>{children}</>,
  DarkTheme: { colors: {} },
  DefaultTheme: { colors: {} },
}));
standIn("expo-router/react-navigation", () => ({
  CommonActions: { navigate: (name: string) => ({ type: "NAVIGATE", payload: { name } }) },
  useHeaderHeight: () => 0,
  HeaderHeightContext: inContext("HeaderHeight"),
  NavigationContext: inContext("Navigation"),
  NavigationRouteContext: inContext("NavigationRoute"),
}));
standIn("expo-router/build/link/preview/native", () => ({
  NativeLinkPreview: View,
  NativeLinkPreviewContent: nothing,
  NativeLinkPreviewAction: nothing,
}));

/** SwiftUI's views (iOS), as far as a menu of actions and a bar button need them. */
const MODIFIERS = ["accessibilityLabel", "disabled", "onTapGesture"];
const LOOKS = ["accessibilityAddTraits", "accessibilityRemoveTraits", "background", "buttonStyle", "contentShape"];
const LOOKS_MORE = ["font", "foregroundStyle", "frame", "glassEffect", "imageScale", "menuIndicator", "menuStyle"];
standIn("@expo/ui/swift-ui/modifiers", () => ({
  ...Object.fromEntries(MODIFIERS.map((name) => [name, (value: unknown) => ({ [name]: value })])),
  ...Object.fromEntries([...LOOKS, ...LOOKS_MORE, "opacity"].map((name) => [name, () => ({})])),
  shapes: inert,
}));
const modified = (p: Props): Props => Object.assign({}, ...(p.modifiers ?? []));
standIn("@expo/ui/swift-ui", () => ({
  Host: View,
  HStack: View,
  VStack: View,
  Section: View,
  Label: View,
  Text,
  Spacer: nothing,
  Image: (p: Props) => {
    const { accessibilityLabel, onTapGesture } = modified(p);
    return accessibilityLabel ? (
      <button type="button" aria-label={accessibilityLabel} disabled={!onTapGesture} onClick={() => onTapGesture()} />
    ) : null;
  },
  Button: (p: Props) => (
    <button
      type="button"
      aria-label={modified(p).accessibilityLabel ?? p.label}
      disabled={modified(p).disabled}
      onClick={() => p.onPress?.()}
    >
      {p.label}
      {p.children}
    </button>
  ),
  Menu: (p: Props) => <Menu name={modified(p).accessibilityLabel}>{p.children}</Menu>,
}));

/** Compose's (Android): the bar's menu, closed. Opening it takes a stand-in that draws its rows. */
const MENU_PARTS = { Items: View, LeadingIcon: View, SelectedLeadingIcon: View, Text: View };
standIn("@expo/ui/jetpack-compose", () => ({
  Host: View,
  DropdownMenu: Object.assign((p: Props) => {
    if (p.expanded) throw new Error("An open Compose menu has no stand-in. Add one to apps/mobile/test/native.tsx");
    return null;
  }, MENU_PARTS),
  DropdownMenuItem: Object.assign(() => null, MENU_PARTS),
  SelectableDropdownMenuItem: Object.assign(() => null, MENU_PARTS),
}));
standIn("@expo/ui/jetpack-compose/modifiers", () => ({ fillMaxSize: () => ({}), padding: () => ({}) }));

/**
 * A native sheet: on screen between `present` and `dismiss`, or as it mounts (`initialDetentIndex`). As the system's,
 * one leaving takes a moment: a sheet that presents as it mounts waits for it, a `present()` made meanwhile shows
 * nothing. `phone.noSheets`: the system presents none.
 */
const sheetsUp = new Set<TrueSheet>();
/** The person flicks the sheet on top down. */
export const flickDown = () => [...sheetsUp].at(-1)?.dismiss();
let sheetGone = Promise.resolve();
let sheetLeaving = false;
class TrueSheet extends React.Component<Props, { up: boolean }> {
  override state = { up: false };
  override componentDidMount() {
    if ((this.props.initialDetentIndex ?? -1) >= 0) void sheetGone.then(this.show);
  }
  override componentWillUnmount() {
    sheetsUp.delete(this);
  }
  show = () => {
    sheetsUp.add(this);
    this.setState({ up: true }, () => this.props.onDidPresent?.({ nativeEvent: {} }));
  };
  present = async () => {
    if (phone.noSheets) throw new Error("no window to present from");
    if (!sheetLeaving) this.show();
  };
  resize = async () => {};
  dismiss = async () => {
    if (!this.state.up) return;
    this.props.onWillDismiss?.({ nativeEvent: {} });
    sheetLeaving = true;
    sheetGone = new Promise((gone) =>
      setTimeout(() => {
        sheetLeaving = false;
        sheetsUp.delete(this);
        this.setState({ up: false }, () => this.props.onDidDismiss?.({ nativeEvent: {} }));
        gone();
      }, 0),
    );
    await sheetGone;
  };
  override render() {
    if (!this.state.up) return null;
    return (
      <div role="dialog">
        {part(this.props.header)}
        {this.props.children}
        {part(this.props.footer)}
      </div>
    );
  }
}
standIn("@lodev09/react-native-true-sheet", () => ({
  TrueSheet,
  TrueSheetOverlay: ({ children }: Props) => <>{children}</>,
}));
standIn("@lodev09/react-native-true-sheet/navigation/expo-router", () => ({
  useTrueSheetNavigation: () => navigation,
}));

// ---------------------------------------------------------------- movement: everything stands where it ends

const shared = (start: unknown) => {
  const box = {
    value: start,
    get: () => box.value,
    set: (next: unknown) => {
      box.value = typeof next === "function" ? next(box.value) : next;
    },
    modify: noop,
    addListener: noop,
    removeListener: noop,
  };
  return box;
};
const useShared = (start: unknown) => useState(() => shared(typeof start === "function" ? start() : start))[0];
/** An animation is where it ends, and says it finished. */
const ends = (to: unknown, _how?: unknown, done?: (finished: boolean) => void) => {
  if (typeof _how === "function") _how(true);
  else done?.(true);
  return to;
};
/** What follows an animated value, asked to look again (`animate`): the UI thread's next frame. */
const reactions = new Set<{ read: () => unknown; react: (now: unknown, was: unknown) => void; was: unknown }>();
export const animate = () => {
  for (const reaction of reactions) {
    const now = reaction.read();
    if (now === reaction.was) continue;
    const { was } = reaction;
    reaction.was = now;
    reaction.react(now, was);
  }
};
/** Where a scroll view was sent from the UI thread. */
export const scrolled: { x: number; y: number }[] = [];
const scrollHears = new Map<(event: Props) => void, string[]>();
/** Sends a list's `event` to what listens to it on the UI thread, as the phone would: gives how many heard it. */
export const scroll = (event: Props) => {
  const heard = [...scrollHears].filter(([, names]) => names.includes(event.eventName));
  for (const [run] of heard) run(event);
  animate();
  return heard.length;
};
/** Whether Reanimated ends what moves at once: as the phone was when the app opened, until the app tells it otherwise. */
let toldStill: boolean | null = null;
function ReducedMotionConfig({ mode }: Props) {
  useEffect(() => {
    toldStill = mode === "always";
    return () => {
      toldStill = null;
    };
  }, [mode]);
  return null;
}
/** As the library's: with several children each gets a wrapper of its own, so the last one left is drawn all over. */
function LayoutAnimationConfig({ skipExiting, children }: Props): ReactNode {
  if (!skipExiting || React.Children.count(children) < 2) return children;
  return React.Children.map(children, (child) => <LayoutAnimationConfig skipExiting>{child}</LayoutAnimationConfig>);
}
/**
 * An animated part is its own plain one. One that comes in with an entrance while nothing is to move isn't drawn:
 * Android can leave it at the opacity of 0 its fade starts from. The app gives none then (`src/ui/entrances.ts`).
 */
const animated = (Part: (props: Props) => ReactNode) =>
  function AnimatedPart(props: Props) {
    const [lost] = useState(() => (toldStill ?? motion.less) && Boolean(props.entering));
    return lost ? null : <Part {...props} />;
  };
const Animated = {
  View: animated(View),
  Text: animated(Text),
  ScrollView: animated(ScrollView),
  FlatList: animated(FlatList),
  Image: nothing,
  createAnimatedComponent: (c: unknown) => c,
};
standIn("react-native-reanimated", () => ({
  default: Animated,
  ...Animated,
  useSharedValue: useShared,
  makeMutable: shared,
  useDerivedValue: (compute: () => unknown) => ({
    get value() {
      return compute();
    },
    get: () => compute(),
  }),
  // Worked out when a test asks (`styleOf`): it stands beside what the view is given.
  useAnimatedStyle: (now: () => Props) => ({ [Symbol()]: now }),
  useAnimatedProps: () => ({}),
  // Its view is there from the start.
  useAnimatedRef: () => useState(() => ({ current: null, observe: (seen: (tag: number) => unknown) => seen(1) }))[0],
  useAnimatedReaction: (read: () => unknown, react: (now: unknown, was: unknown) => void) =>
    useEffect(() => {
      const reaction = { read, react, was: null };
      reactions.add(reaction);
      return () => void reactions.delete(reaction);
    }, []),
  useAnimatedScrollHandler: () => noop,
  useEvent: (run: (event: Props) => void, names: string[]) =>
    useState(() => ({
      workletEventHandler: {
        registerForEvents: () => void scrollHears.set(run, names),
        unregisterFromEvents: () => void scrollHears.delete(run),
      },
    }))[0],
  useFrameCallback: () => ({ setActive: noop, isActive: false }),
  useScrollOffset: () => useShared(0),
  useReducedMotion: () => motion.less,
  ReducedMotionConfig,
  LayoutAnimationConfig,
  withTiming: ends,
  withSpring: ends,
  withDecay: () => 0,
  withDelay: (_ms: number, to: unknown) => to,
  withSequence: (...to: unknown[]) => to.at(-1),
  withRepeat: (to: unknown) => to,
  cancelAnimation: noop,
  scrollTo: (_view: unknown, x: number, y: number) => void scrolled.push({ x, y }),
  setNativeProps: noop,
  measure: () => null,
  interpolate: () => 0,
  interpolateColor: () => "transparent",
  runOnJS: (f: unknown) => f,
  cubicBezier: () => "ease",
  css: { create: (styles: unknown) => styles, keyframes: (frames: unknown) => frames },
  Extrapolation: { CLAMP: "clamp" },
  ReduceMotion: { Never: "never", System: "system", Always: "always" },
  ...inertAll(["Easing", "FadeIn", "FadeOut", "FadeInUp", "FadeInDown", "FadeInRight", "FadeOutRight", "FadeOutUp"]),
  ...inertAll(["LinearTransition", "SlideInDown", "SlideOutDown", "Keyframe"]),
}));
/** What the UI thread tells the app's own, which hears it at once unless it is `busy`. */
let waiting: (() => void)[] | null = null;
/** The app's thread stops hearing the UI's: what it gives back lets it hear all of it, in order. */
export const busy = () => {
  const kept: (() => void)[] = [];
  waiting = kept;
  return () => {
    waiting = null;
    for (const hear of kept) hear();
  };
};
standIn("react-native-worklets", () => ({
  scheduleOnRN: (f: (...args: unknown[]) => void, ...args: unknown[]) =>
    waiting ? void waiting.push(() => f(...args)) : f(...args),
  scheduleOnUI: (f: (...args: unknown[]) => void, ...args: unknown[]) => f(...args),
}));

const gesture = () => ({});
/** However gestures share a part (one before another, at once, the first to start), each of them is on it. */
const together = (...all: Props[]) => ({ all });
/** One made by `Gesture.Pan()` and the like, which nothing reads yet: a test that drags or holds it fails by its name. */
const unread = only("Gesture", {});
const alone = (gesture: Props): Props[] =>
  gesture === inert ? [{ pan: unread, hold: unread }] : gesture.all ? gesture.all.flatMap(alone) : [gesture];
/** The pans on each part a finger can hold or drag, as the app set them up, by the element around that part. */
export const pans = new WeakMap<Element, Props[]>();
/** The long presses on each part that has its own, by the same element. */
export const longPresses = new WeakMap<Element, Props[]>();
/** The gestures the app ended itself with the finger still down, by the tag each is told as it begins (`rest`). */
export const ended = new Set<number>();
/** The app has the gesture on (`enabled`, a value or one of the UI thread's). */
export const isOn = ({ enabled }: Props) => (enabled?.get ? enabled.get() : enabled) !== false;
/** What a finger that lands on this part begins of its long presses, the innermost first. */
export const holdsUnder = (el: Element) => gesturesOf(longPresses, el).filter((one) => one !== unread && isOn(one));
/** Those of a kind (`pans`, `longPresses`) on this part and on what holds it, the innermost first. */
export function gesturesOf(kind: WeakMap<Element, Props[]>, el: Element) {
  const found: Props[] = [];
  for (let at = el.closest("[data-gesture]"); at; at = at.parentElement?.closest("[data-gesture]") ?? null)
    found.push(...(kind.get(at) ?? []));
  return found;
}
function GestureDetector({ gesture, children }: Props) {
  const own = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!own.current) return;
    const each = alone(gesture);
    pans.set(
      own.current,
      each.flatMap((one) => one.pan ?? []),
    );
    longPresses.set(
      own.current,
      each.flatMap((one) => one.hold ?? []),
    );
  });
  return (
    <div ref={own} data-gesture="">
      {children}
    </div>
  );
}
standIn("react-native-gesture-handler", () => ({
  GestureDetector,
  GestureHandlerRootView: View,
  ScrollView,
  Gesture: inert,
  usePanGesture: (pan: Props) => ({ pan }),
  useTapGesture: gesture,
  useLongPressGesture: (hold: Props) => ({ hold }),
  usePinchGesture: gesture,
  useManualGesture: gesture,
  useExclusiveGestures: together,
  useSimultaneousGestures: together,
  useCompetingGestures: together,
  GestureStateManager: { fail: (tag: number) => void ended.add(tag) },
}));
standIn("react-native-gesture-handler/ReanimatedSwipeable", () => ({
  default: ({ children, renderLeftActions, renderRightActions }: Props) => (
    <div>
      {renderLeftActions?.(shared(0), shared(0), { close: noop })}
      {children}
      {renderRightActions?.(shared(0), shared(0), { close: noop })}
    </div>
  ),
  SwipeDirection: { LEFT: "left", RIGHT: "right" },
}));

// ---------------------------------------------------------------- drawings: nothing to read in them

const SKIA = ["Path", "Group", "Picture", "Rect", "Fill", "LinearGradient", "Shader", "Image", "DashPathEffect"];
const SKIA_MORE = ["RoundedRect", "Mask", "Circle", "Blur", "Line", "SweepGradient", "ImageShader"];
const SKIA_VALUES = ["Skia", "createPicture", "vec", "rect", "rrect", "ImageFormat", "FilterMode", "MipmapMode"];
const SKIA_ENUMS = [
  "PaintStyle",
  "ClipOp",
  "TileMode",
  "AlphaType",
  "ColorType",
  "StrokeCap",
  "StrokeJoin",
  "BlendMode",
];
const readers = new Set<() => void>();
let behind = false;
/** Skia reads what a canvas holds in its own time: on a busy phone (`wait`) long after the screen has the canvas. */
export const canvases = {
  wait: () => {
    behind = true;
  },
  read: () => {
    behind = false;
    for (const reader of readers) reader();
  },
};
const readsIt = (reader: () => void) => {
  readers.add(reader);
  return () => void readers.delete(reader);
};
/** Its drawings show nothing, but a component among them runs. `data-canvas`: it is there, with something drawn in it. */
const Canvas = ({ children }: Props) =>
  useSyncExternalStore(readsIt, () => behind) ? null : <div data-canvas="">{children}</div>;
standIn("@shopify/react-native-skia", () => ({
  Canvas,
  ...Object.fromEntries([...SKIA, ...SKIA_MORE].map((name) => [name, nothing])),
  ...inertAll([...SKIA_VALUES, ...SKIA_ENUMS, "makeImageFromView", "usePathValue"]),
}));
const SVG = ["Path", "Rect", "G", "Defs", "Circle", "ClipPath", "Line", "Ellipse", "Polygon", "LinearGradient", "Stop"];
standIn("react-native-svg", () => ({
  default: nothing,
  Svg: nothing,
  SvgXml: nothing,
  ...Object.fromEntries(SVG.map((name) => [name, nothing])),
}));
/** `data-picture`: what it loads and how, as no one reads it on the screen. */
const picture = ({ source, cachePolicy, recyclingKey, transition, ...p }: Props) => (
  <div
    {...aria(p)}
    role={p.accessibilityLabel ? "img" : undefined}
    data-picture={JSON.stringify({ source, cachePolicy, recyclingKey, transition })}
  />
);
standIn("expo-image", () => ({
  Image: Object.assign(picture, {
    prefetch: async () => true,
    clearMemoryCache: noop,
    getCachePathAsync: async () => null,
  }),
  useImage: () => null,
}));
standIn("expo-linear-gradient", () => ({ LinearGradient: View }));
standIn("expo-blur", () => ({ BlurView: View }));
/** `first`, among what it was given (`given`): what the system was asked for as it was first drawn. */
function GlassView(p: Props) {
  const [first] = useState(p.glassEffectStyle);
  return <View {...p} first={first} />;
}
standIn("expo-glass-effect", () => ({ GlassView, isLiquidGlassAvailable: () => true }));

// ---------------------------------------------------------------- the window and the keyboard

/** The status bar and the home indicator: none, unless what is drawn takes some of it for itself. */
const SafeAreaInsetsContext = React.createContext({ top: 0, bottom: 0, left: 0, right: 0 });
standIn("react-native-safe-area-context", () => ({
  SafeAreaProvider: View,
  SafeAreaInsetsContext,
  useSafeAreaInsets: () => React.useContext(SafeAreaInsetsContext),
  useSafeAreaFrame: () => ({ x: 0, y: 0, width: WINDOW.width, height: WINDOW.height }),
}));
/** The keyboard as its library follows it: how high it stands (negative while up) and how far along its way. */
export const keyboard = { height: shared(0), progress: shared(0) };
const keysHear = new Set<Props>();
/** One event of a keyboard's move, `height` tall; its values follow every one but the first, which says where it goes. */
export const keys = (event: "onStart" | "onMove" | "onInteractive" | "onEnd", height: number, progress: number) => {
  if (event !== "onStart") {
    keyboard.height.set(-height);
    keyboard.progress.set(progress);
  }
  for (const hears of keysHear) hears[event]?.({ height, progress });
  animate();
};
/** The field typed in last: the keyboard's library keeps it after it is left. */
let lastField: HTMLElement | null = null;
/** The keyboard's Next (from that field, the next one that takes typing), its way back, and that field again. */
const setFocusTo = (which: "prev" | "current" | "next") => {
  if (which === "current") return lastField?.focus();
  const fields = [...document.querySelectorAll<HTMLElement>("input, textarea")].filter(
    (el) => el === lastField || !(el.hasAttribute("disabled") || el.closest("[hidden]")),
  );
  const at = lastField ? fields.indexOf(lastField) : -1;
  if (at >= 0) fields[at + (which === "next" ? 1 : -1)]?.focus();
};
standIn("react-native-keyboard-controller", () => ({
  KeyboardProvider: ({ children }: Props) => <>{children}</>,
  KeyboardAwareScrollView: ScrollView,
  KeyboardAvoidingView: View,
  KeyboardStickyView: View,
  KeyboardGestureArea: View,
  // The system's bar over the keyboard (‹ ›, Done): whether the screen has it.
  KeyboardToolbar: Object.assign(() => <div role="toolbar" />, { Prev: nothing, Next: nothing, Done: nothing }),
  OverKeyboardView: ({ visible, children }: Props) => (visible ? children : null),
  KeyboardController: {
    dismiss: async () => hideKeyboard(),
    setFocusTo,
    isVisible: () => now.keyboard,
    preload: noop,
  },
  KeyboardEvents: { addListener: hear },
  useKeyboardHandler: (hears: Props) =>
    useEffect(() => {
      keysHear.add(hears);
      return () => void keysHear.delete(hears);
    }),
  useGenericKeyboardHandler: noop,
  useKeyboardState: () => false,
  useKeyboardContext: () => ({ enabled: true, setEnabled: noop, reanimated: keyboard }),
  useReanimatedKeyboardAnimation: () => keyboard,
}));
standIn("react-native-screens/experimental", () => ({ ScrollToTopGuard: View }));

// ---------------------------------------------------------------- the phone's own services

standIn("expo", () => ({
  requireOptionalNativeModule: () => null,
  requireNativeView: () => View,
  useEventListener: noop,
}));
standIn("expo-constants", () => ({ default: { expoConfig: { version: "1.0.0", extra: {} }, platform: {} } }));
standIn("expo-localization", () => ({ getLocales: () => [{ languageTag: "en" }] }));
standIn("expo-system-ui", () => ({ setBackgroundColorAsync: async () => {} }));
standIn("expo-haptics", () => ({
  ImpactFeedbackStyle: {},
  NotificationFeedbackType: {},
  AndroidHaptics: {},
  impactAsync: async () => {},
  selectionAsync: async () => {},
  notificationAsync: async () => {},
  performAndroidHapticsAsync: async () => {},
}));
standIn("expo-clipboard", () => ({
  setStringAsync: async (text: string, options?: { android?: { isSensitive?: boolean } }) => {
    if (phone.refusesCopy) return false;
    phone.copied.push(options?.android?.isSensitive ? { secret: text } : text);
    return true;
  },
  hasImageAsync: async () => false,
  getStringAsync: async () => {
    const last = phone.copied.at(-1) ?? "";
    return typeof last === "string" ? last : last.secret;
  },
}));
const openBrowserAsync = async (url: string) => {
  phone.links.push(url);
  return { type: "cancel" };
};
standIn("expo-web-browser", () => ({
  openBrowserAsync,
  openAuthSessionAsync: async (url: string) => {
    const closed = await openBrowserAsync(url);
    const back = await phone.signInPage(url);
    return back ? { type: "success", url: back } : closed;
  },
  dismissBrowser: noop,
  WebBrowserPresentationStyle: {},
}));
standIn("expo-crypto", () => ({
  randomUUID: () => crypto.randomUUID(),
  getRandomBytes: (n: number) => crypto.getRandomValues(new Uint8Array(n)),
  getRandomValues: (a: Uint8Array<ArrayBuffer>) => crypto.getRandomValues(a),
}));
/** The screen is kept on while something asks for it. */
standIn("expo-keep-awake", () => ({
  useKeepAwake: () =>
    useEffect(() => {
      phone.awake++;
      return () => void phone.awake--;
    }, []),
}));
standIn("expo-status-bar", () => ({ StatusBar: () => null }));
standIn("expo-screen-orientation", () => ({
  OrientationLock: { DEFAULT: 0, PORTRAIT_UP: 3, LANDSCAPE: 5 },
  lockAsync: async () => {},
}));
standIn("expo-network", () => ({
  useNetworkState: () => ({ isConnected: true, isInternetReachable: true }),
  addNetworkStateListener: listener,
  getNetworkStateAsync: async () => ({ isConnected: true, isInternetReachable: true }),
}));
const kept = new Map<string, string>();
standIn("expo-secure-store", () => ({
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => void kept.set(key, value),
  getItemAsync: async (key: string) => kept.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void kept.set(key, value),
  deleteItemAsync: async (key: string) => void kept.delete(key),
}));
type Refusal = { status: number; code?: string } | null;
/**
 * Signed in as the made-up workspace's person (`render.tsx` says who), each server's cookie by its address (`cookies`).
 * Another person is there once the app reads its session again (`read`: a session that came by itself). `asked`: what
 * the app asked of the sign-in's server, and `answer`, its refusal of one (null: done).
 */
export const session = {
  user: null as { id: string; name: string; email: string } | null,
  cookies: {} as Record<string, string | Promise<string>>,
  asked: [] as [what: string, input: unknown][],
  answer: null as ((what: string) => Refusal | Promise<Refusal>) | null,
  read: async () => {},
};
const signInRequest = (what: string) => async (input: unknown) => {
  session.asked.push([what, input]);
  const error = (await session.answer?.(what)) ?? null;
  return { data: error ? null : {}, error };
};
standIn("expo-apple-authentication", () => ({ isAvailableAsync: async () => false }));
standIn("@better-auth/expo/client", () => ({ expoClient: nothing }));
standIn("better-auth/react", () => ({
  createAuthClient: ({ baseURL }: { baseURL: string }) =>
    only("authClient", {
      useSession: () => {
        const [, setReads] = useState(0);
        const refetch = useCallback(async () => setReads((n) => n + 1), []);
        session.read = refetch;
        return { data: session.user && { user: session.user }, isPending: false, refetch };
      },
      $store: { listen: noop },
      $fetch: (path: string, { body }: { body: unknown }) => signInRequest(path)(body),
      getCookie: () => session.cookies[baseURL] ?? "",
      signOut: async () => {},
      signIn: only("authClient.signIn", {
        email: signInRequest("signIn"),
        social: signInRequest("signIn.social"),
      }),
      getSession: async () => ({ data: session.user && { user: session.user } }),
      signUp: only("authClient.signUp", { email: signInRequest("signUp") }),
      requestPasswordReset: signInRequest("requestPasswordReset"),
      resetPassword: signInRequest("resetPassword"),
    }),
}));

standIn("@legendapp/list/react-native", () => ({ useSyncLayout: () => noop }));
/**
 * A conversation's list: every row drawn, at its end (`gap` points short of it when a test says so). `moves`: where it
 * was sent, in order. `props`: what the screen handed it, for a test to scroll it (`onStartReached`).
 * `firstEnd`: the room it kept under its last message as it was first drawn.
 */
export const chatList = { gap: 0, ready: true, moves: [] as Props[], props: {} as Props, firstEnd: 0 };
const sizeHeard = new Set<(size: number) => void>();
/** The list's rows are now this tall in all. */
export const resizeChatList = (size: number) => {
  for (const hear of [...sizeHeard]) hear(size);
};
function LegendList({ ref, refScrollView: _s, ...props }: Props) {
  chatList.props = props;
  useState(() => {
    chatList.firstEnd = props.contentInsetEndAdjustment.get();
  });
  const indexByKey = (key: string) => {
    const at = chatList.props.data.findIndex((row: unknown, i: number) => props.keyExtractor(row, i) === key);
    return at < 0 ? undefined : at;
  };
  const move = (to: string) => async (how: Props) => void chatList.moves.push({ to, ...how });
  useImperativeHandle(ref, () =>
    only("the list", {
      getState: () =>
        only("the list's state", {
          distanceFromEnd: chatList.gap,
          isAtEnd: chatList.gap === 0,
          isFollowingEnd: chatList.gap === 0,
          isGlidingToEnd: false,
          scroll: 0,
          scrollLength: WINDOW.height,
          contentLength: 72 * chatList.props.data.length,
          start: 0,
          end: chatList.props.data.length - 1,
          indexByKey,
          positionByKey: () => 0,
          sizeAtIndex: () => 72,
          listen: (what: string, hear: (size: number) => void) => {
            if (what !== "totalSize") return noop;
            sizeHeard.add(hear);
            return () => void sizeHeard.delete(hear);
          },
        }),
      scrollToEnd: move("end"),
      scrollToIndex: move("index"),
      scrollToOffset: move("offset"),
      // Nothing is laid out: no card can say where it stands in the list.
      getNativeScrollRef: () => null,
      anchorVisibleContent: () => null,
      reportContentInset: noop,
    }),
  );
  // As the list itself: with no row laid out it never says so.
  const laidOut = props.data.length > 0;
  useEffect(() => void (chatList.ready && laidOut && props.onReady?.()), [laidOut]);
  return <FlatList {...props} />;
}
standIn("@legendapp/list/keyboard", () => ({ KeyboardAwareLegendList: LegendList }));

standIn("react-native-pager-view", () => ({
  default: class PagerView extends React.Component<Props> {
    setPage = noop;
    setPageWithoutAnimation = noop;
    override render() {
      return <div>{this.props.children}</div>;
    }
  },
}));
standIn("expo-screen-orientation", () => ({
  OrientationLock: { DEFAULT: 0, PORTRAIT_UP: 3, LANDSCAPE: 5 },
  lockAsync: async () => {},
}));
/** A web page inside the app: nothing of it runs here. */
standIn("react-native-webview", () => ({ WebView: ({ ref: _, ...p }: Props) => <div ref={useNative(null, p)} /> }));
standIn("expo-router/native-tabs", () => ({ NativeTabs: ({ children }: Props) => <>{children}</> }));
/** A permission the person was never asked for. */
const unasked = async () => ({ status: "undetermined", granted: false, canAskAgain: true });
/**
 * The microphone and the speaker. `log`, in order: each way the app set its audio session up, and what the recorder and
 * the speaker did. `asks`: how often it asked whether it may record; `allowed`: it may. `broken`: the recorder won't
 * start. `on`: it records now. A take has recorded `ms` as soon as it runs, in a file that can be made one with the
 * rest (`joins`) once both are read (`reads`). `at`: how far into its file the speaker is (s). `silent`: the speaker
 * won't play. `opens`: the microphone's session waits for it.
 */
export const audio = {
  log: [] as unknown[],
  asks: 0,
  allowed: false,
  broken: false,
  joins: true,
  silent: false,
  opens: null as Promise<void> | null,
  reads: null as Promise<void> | null,
  on: false,
  ms: 3000,
  at: 0,
};
const micAsked = async () => {
  audio.asks++;
  return { ...(await unasked()), granted: audio.allowed };
};
class AudioRecorder {
  uri: string | null = null;
  ready = false;
  on = false;
  constructor() {
    audio.log.push("recorder made");
  }
  getStatus = () => ({
    canRecord: this.ready,
    isRecording: this.on,
    durationMillis: this.on ? audio.ms : 0,
    metering: -20,
  });
  prepareToRecordAsync = async () => {
    if (audio.broken) throw new Error("the recorder is taken");
    if (this.ready && system.OS === "android") throw new Error("already prepared");
    this.ready = true;
    audio.log.push("ready");
  };
  record = () => {
    if (!this.ready) throw new Error("not prepared");
    this.on = audio.on = true;
    this.uri = `cache/take-${crypto.randomUUID()}.m4a`;
    files.set(this.uri, audio.joins ? String.fromCharCode(...m4a([3], 1)) : "unreadable");
    audio.log.push("records");
  };
  stop = async () => {
    this.on = audio.on = false;
    this.ready = false;
  };
  release = () => {
    this.on = audio.on = false;
    this.ready = false;
  };
}
standIn("expo-audio", () => ({
  RecordingPresets: { HIGH_QUALITY: {} },
  getRecordingPermissionsAsync: micAsked,
  requestRecordingPermissionsAsync: micAsked,
  setAudioModeAsync: async (mode: Props) => {
    audio.log.push(mode);
    if (mode.allowsRecording) await audio.opens;
  },
  AudioModule: only("AudioModule", { AudioRecorder }),
  createAudioPlayer: (source: { uri: string } | null) =>
    only("the player", {
      volume: 1,
      get currentTime() {
        return audio.at;
      },
      duration: 3,
      currentStatus: { playbackState: "ready", isLoaded: true, playing: true, isBuffering: false },
      play: () => {
        if (audio.silent) throw new Error("the speaker is taken");
        audio.log.push(`plays ${source?.uri.split("/").at(-1)}`);
      },
      pause: noop,
      seekTo: async (to: number) => {
        audio.at = to;
      },
      replace: (next: { uri: string }) => {
        source = next;
        audio.at = 0;
      },
      setPlaybackRate: noop,
      clearLockScreenControls: noop,
      setActiveForLockScreen: noop,
      addListener: hear,
    }),
}));

/** What the app keeps on the phone, by address. */
export const files = new Map<string, string>();
const addressOf = (parts: unknown[]) => parts.map((p) => (p as { uri?: string }).uri ?? String(p)).join("/");
class Directory {
  uri: string;
  exists = true;
  constructor(...parts: unknown[]) {
    this.uri = addressOf(parts);
  }
  create = noop;
}
class File {
  uri: string;
  constructor(...parts: unknown[]) {
    this.uri = addressOf(parts);
  }
  get name() {
    return this.uri.split("/").at(-1) ?? "";
  }
  get exists() {
    return files.has(this.uri);
  }
  get size() {
    return files.get(this.uri)?.length ?? 0;
  }
  write = (what: string | Uint8Array) =>
    void files.set(this.uri, typeof what === "string" ? what : String.fromCharCode(...what));
  textSync = () => files.get(this.uri) ?? "";
  bytes = async () => {
    const all = Uint8Array.from(this.textSync(), (letter) => letter.charCodeAt(0));
    await audio.reads;
    return all;
  };
  delete = () => void files.delete(this.uri);
  moveSync = (to: File) => {
    files.set(to.uri, this.textSync());
    files.delete(this.uri);
    this.uri = to.uri;
  };
}
standIn("expo-file-system", () => ({
  Directory,
  File,
  Paths: only("Paths", { cache: { uri: "cache" }, document: { uri: "documents" }, bundle: { uri: "app" } }),
}));
standIn("expo-sharing", () => ({
  isAvailableAsync: async () => true,
  shareAsync: async (uri: string) => void phone.shared.push(uri),
}));
standIn("expo-document-picker", () => ({
  getDocumentAsync: async () => ({ canceled: phone.picks.length === 0, assets: phone.picks }),
}));
standIn("expo-media-library", () => ({ usePermissions: () => [null, unasked, unasked] }));
standIn("expo-camera", () => ({ useCameraPermissions: () => [null, unasked, unasked], CameraView: nothing }));
standIn("expo-notifications", () => ({
  DEFAULT_ACTION_IDENTIFIER: "open",
  setNotificationHandler: noop,
  getLastNotificationResponse: () => null,
  clearLastNotificationResponse: noop,
  addNotificationResponseReceivedListener: (run: (what: unknown) => void) => hear("notification tapped", run),
  addPushTokenListener: listener,
  setBadgeCountAsync: async () => true,
  getPresentedNotificationsAsync: async () => [],
  getPermissionsAsync: unasked,
}));
