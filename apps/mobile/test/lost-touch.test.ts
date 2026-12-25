import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { ROOT } from "../../web/test/ratchet";

const babel: typeof import("@babel/core") = await import(Bun.resolveSync("@babel/core", join(ROOT, "apps/web")));
const PRESET = Bun.resolveSync("babel-preset-expo", import.meta.dir);
const RN = dirname(Bun.resolveSync("react-native/package.json", import.meta.dir));
const outside = createRequire(join(RN, "package.json"));
const helpers = createRequire(PRESET);

type Heard = Record<string, () => unknown>;
/** A part of the screen as React Native's own code reads it: what it is told, and nothing around it. */
class Part {
  constructor(public props: Heard) {}
  contains(other: Part) {
    return other === this;
  }
}

/** React Native's installed files, built as the app's are and run on `given` in place of what only a phone has. */
function installed(given: Record<string, unknown>) {
  const loaded = new Map<string, unknown>();
  const load = (path: string): unknown => {
    const name = path.slice(RN.length + 1).replace(/\.js$/, "");
    if (name in given) return given[name];
    if (loaded.has(path)) return loaded.get(path);
    const code = babel.transformFileSync(path, {
      babelrc: false,
      configFile: false,
      presets: [PRESET],
      caller: { name: "metro", platform: "ios" } as never,
    })?.code;
    const module = { exports: {} as unknown };
    loaded.set(path, module.exports);
    new Function("module", "exports", "require", "__DEV__", code ?? "")(
      module,
      module.exports,
      (asked: string) => {
        if (asked in given) return given[asked];
        if (asked.startsWith(".")) return load(Bun.resolveSync(asked, dirname(path)));
        return asked.startsWith("@babel/runtime") ? helpers(asked) : outside(asked);
      },
      false,
    );
    loaded.set(path, module.exports);
    return module.exports;
  };
  return (name: string) => load(join(RN, name)) as Record<string, never>;
}

/** The phone's screen under React's renderer: `touch` tells it what a finger did, and to which part. */
function screen() {
  let tell = (_part: unknown, _what: string, _touch: unknown) => {};
  const events = { customBubblingEventTypes: {}, customDirectEventTypes: {} };
  const load = installed({
    "Libraries/ReactNative/FabricUIManager": { getFabricUIManager: () => null },
    "Libraries/Renderer/shims/ReactNativeViewConfigRegistry": events,
    "src/private/webapis/dom/nodes/ReadOnlyElement": { __esModule: true, default: Part },
    "src/private/webapis/dom/nodes/internals/NodeInternals": {
      getCurrentProps: (part: Part) => part.props,
      getNativeElementReference: () => null,
    },
    "react-native/setup-env": {},
    get "react-native/react-private-interface"() {
      return {
        dispatchNativeEvent: load("src/private/renderer/events/dispatchNativeEvent.js").default,
        fabricUIManager: { registerEventHandler: (hears: typeof tell) => (tell = hears) },
        RawEventEmitter: { emit: () => {} },
        ReactFiberErrorDialog: { showErrorDialog: () => false },
        ReactNativeFeatureFlags: { enableNativeEventTargetEventDispatching: () => true },
        ReactNativeViewConfigRegistry: events,
      };
    },
  });
  const internals = load("src/private/webapis/dom/events/internals/EventTargetInternals.js");
  Object.assign(Part.prototype, { [internals.EVENT_TARGET_GET_THE_PARENT_KEY as symbol]: () => null });
  load("Libraries/Renderer/implementations/ReactFabric-prod.js");
  return (what: "topTouchStart" | "topTouchEnd", part: Part | null) => {
    const finger = { identifier: 0, pageX: 0, pageY: 0, timestamp: 0 };
    tell(part && { stateNode: { canonical: { publicInstance: part } } }, what, {
      touches: what === "topTouchStart" ? [finger] : [],
      changedTouches: [finger],
    });
  };
}

test("a button that goes away under the finger that pressed it doesn't take the next tap with it", () => {
  const touch = screen();
  const pressed: string[] = [];
  const button = (name: string) =>
    new Part({ onStartShouldSetResponder: () => true, onResponderGrant: () => void pressed.push(name) });
  touch("topTouchStart", button("Approve"));
  // Approved, its card changed: the finger lifts from nothing.
  touch("topTouchEnd", null);
  touch("topTouchStart", button("Send"));
  expect(pressed).toEqual(["Approve", "Send"]);
});
