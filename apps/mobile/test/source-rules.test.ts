import { expect, test } from "bun:test";
import { jsxTags } from "../../web/test/jsx-scan";
import { files, read } from "../../web/test/ratchet";

/** The app's own files, by path, with their text. */
const sources = new Map(files("apps/mobile/{src,app}/**/*.{ts,tsx}").map((path) => [path, read(path)]));
const where = (test: (code: string, path: string) => boolean) =>
  [...sources].filter(([path, code]) => test(code, path)).map(([path]) => path.replace("apps/mobile/", ""));

const FIELDS = [
  "TextInput",
  "TextArea",
  "InputField",
  "GroupedTextField",
  "AuthField",
  "PasteField",
  "Input",
  "TypeBar",
];
/** What a field holds or is called, read off its `value`, label or placeholder, or the helper that spreads them. */
const SECRET =
  /(?:value=\{|abel=\{|placeholder=\{|\.\.\.text\()[^}]*(?:secret|password|token|apiKey|accessKey|\.key\b|Key"|pasteLabel)/i;
/** The names of a tag's own props: what is inside their braces is left out. */
const propNames = (props: string): string => {
  const outer = props.replace(/\{[^{}]*\}/g, "");
  return outer === props ? props : propNames(outer);
};

test("a field that takes a secret hides what is typed in it", () => {
  const fields = [...sources].flatMap(([path, code]) =>
    FIELDS.flatMap((tag) => jsxTags(code, tag)).map(({ props }) => ({
      path: path.replace("apps/mobile/src/", ""),
      secret: SECRET.test(props),
      hidden: /\b(?:secureTextEntry|secret)\b/.test(propNames(props)),
    })),
  );
  expect(fields.filter((field) => field.secret && !field.hidden)).toEqual([]);
  // Hidden too, though their words don't say what they take: a new one is added here, and none stops hiding unseen.
  expect(fields.filter((field) => field.hidden && !field.secret).map((field) => field.path)).toEqual([
    "features/ai/AddAccount.tsx",
    "features/ai/KeyRows.tsx",
    "features/ai/parts.tsx",
    "features/browser/parts.tsx",
    "features/computer/AgentScreen.tsx",
    "features/connectors/ConnectForm.tsx",
    "features/connectors/PluginFlow.tsx",
    "features/connectors/PluginFlow.tsx",
    "features/connectors/RequestHeaders.tsx",
    "features/vault/VaultConnectScreen.tsx",
    "ui/SecretInput.tsx",
    "ui/auth/PasswordField.tsx",
  ]);
  // Its field of several lines, which the system never hides, draws no words of its own.
  expect(read("apps/mobile/src/ui/SecretInput.tsx")).toMatch(
    /multiline[^>]*styles\.unseen[\s\S]*unseen: \{ color: "transparent"/,
  );
});

test("every field a person types in has a name a screen reader says", () => {
  const unnamed = [...sources].flatMap(([path, code]) =>
    // What types into the agent's browser names its own field.
    FIELDS.filter((tag) => tag !== "TypeBar")
      .flatMap((tag) => jsxTags(code, tag))
      // `{...props}`: a field's own file, whose callers name it. `...text(`: the helper that names what it spreads.
      .filter(({ props }) => !/\{\.\.\.(?:props\}|text\()/.test(props))
      .filter(({ props }) => !/\b(?:accessibilityLabel|label)\b/.test(propNames(props)))
      .map(({ index }) => `${path}:${code.slice(0, index).split("\n").length}`),
  );
  expect(unnamed).toEqual([]);
});

/**
 * When a part is hidden, read off either system's prop: always, or on a condition written the one way for both
 * (`!open` for `open ? "auto" : "no-hide-descendants"`).
 */
const hiddenWhen = (value: string): string => {
  const choice = /^(.+?) \? (.+?) : .+$/.exec(value);
  const said = choice ? (choice[2] === '"no-hide-descendants"' ? choice[1] : `!${choice[1]}`) : value;
  return (said ?? "")
    .replace(/^(?:true|"no-hide-descendants")$/, "always")
    .replace(/^Boolean\((.*)\)$/, "$1")
    .replace(/^!(\w+) === (\w+)$/, "$1 !== $2");
};

test("what one system's screen reader skips, the other's skips too", () => {
  const oneSided = [...sources].flatMap(([path, code]) => {
    const marks = [
      ...code.matchAll(
        /\b(accessibilityElementsHidden|importantForAccessibility)(?:=\{([^{}]*)\}|=("[^"]*")|: ([^,}]*?)(?: as const)?(?=[\s,}])|(?=[\s/>]))/g,
      ),
    ].map((m) => ({ prop: m[1], when: hiddenWhen(m[2] ?? m[3] ?? m[4] ?? "true"), at: m.index }));
    const line = (at: number) => code.slice(0, at).split("\n").length;
    // The two are written side by side, in either order.
    return marks.flatMap((mark, i) => {
      const other = marks[i % 2 ? i - 1 : i + 1];
      const paired =
        other && other.prop !== mark.prop && other.when === mark.when && Math.abs(line(other.at) - line(mark.at)) <= 1;
      return paired ? [] : [`${path}:${line(mark.at)} ${mark.prop} ${mark.when}`];
    });
  });
  expect(oneSided).toEqual([]);
  // `aria-hidden` says both at once, but only on a view or a text: a drawing takes it and stays read.
  const drawn = ["Svg", "Image", "ExpoImage"];
  expect(
    where((code) => drawn.some((tag) => jsxTags(code, tag).some(({ props }) => /aria-hidden/.test(props)))),
  ).toEqual([]);
});

test("the iPhone's widgets are loaded by the iPhone's files alone: Android has nothing behind them", () => {
  const imports = (path: string, name: string) =>
    new RegExp(`(?:from |import |import\\(|require\\()"[^"]*${name}"`).test(sources.get(path) ?? "");
  const loads = [...sources.keys()].filter((path) => imports(path, "expo-widgets"));
  // A file that loads them and isn't an iPhone's own is itself loaded only by one that is.
  const shared = loads.filter((path) => !path.includes(".ios."));
  const loaders = shared.flatMap((path) => {
    // A route is loaded by the router, with no import to find.
    if (path.startsWith("apps/mobile/app/")) return [path];
    const name = path.replace(/^.*\//, "/").replace(/\.tsx?$/, "");
    return [...sources.keys()].filter((from) => imports(from, name) && !from.includes(".ios."));
  });
  expect(loads.length).toBeGreaterThan(0);
  expect(loaders).toEqual([]);
});

test("what makes room for the keyboard knows where it stands: a call's bar moves every page down", () => {
  const blind = [...sources].flatMap(([path, code]) =>
    jsxTags(code, "KeyboardAvoidingView")
      .filter(({ props }) => !/\bautomaticOffset(?!=)/.test(props))
      .map(() => path.replace("apps/mobile/src/", "")),
  );
  // Its own window, over the bar.
  expect(blind).toEqual(["features/devices/PhoneLive.tsx"]);
});

test("no face draws itself again on each frame: only a routine's pixels do, a few times a second", () => {
  expect(where((code) => code.includes("useFrameTime("))).toEqual([
    "src/agent/live.tsx",
    "src/features/routines/RunPixels.tsx",
  ]);
});

test("each piece of work with no screen of its own is mounted by the app", () => {
  const works = where((code, path) => code.includes(`export function ${path.match(/(\w+Work)\.tsx$/)?.[1]}(`));
  expect(works.length).toBeGreaterThan(1);
  const idle = works.filter((path) => {
    const name = path.replace(/^.*\/|\.tsx$/g, "");
    return where((code, from) => !from.endsWith(path) && jsxTags(code, name).length > 0).length === 0;
  });
  expect(idle).toEqual([]);
});
