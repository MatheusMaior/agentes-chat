import { expect, test } from "bun:test";
import { dirname, join } from "node:path";
import type { NodePath, types as t } from "@babel/core";
import { files, ROOT, read } from "../../web/test/ratchet";

type Scope = NodePath["scope"];

const babel: typeof import("@babel/core") = await import(Bun.resolveSync("@babel/core", join(ROOT, "apps/web")));
const WORKLETS = Bun.resolveSync("react-native-worklets/plugin", import.meta.dir);
const SOURCES = files("apps/mobile/{src,app}/**/*.{ts,tsx}").map((path) => ({ path, text: read(path) }));

/** A file as the app's build leaves it: the worklets plugin has made each worklet, directive or not, a factory. */
function build(path: string, text: string) {
  const out = babel.transformSync(text, {
    filename: join(ROOT, path),
    babelrc: false,
    configFile: false,
    code: false,
    ast: true,
    plugins: [WORKLETS],
    parserOpts: { plugins: ["typescript", "jsx"] },
  });
  let program: NodePath<t.Program> | undefined;
  babel.traverse(out?.ast as t.File, {
    Program(found) {
      program = found;
      found.stop();
    },
  });
  return program as NodePath<t.Program>;
}
const built = new Map<string, NodePath<t.Program>>();
function file(path: string) {
  const program = built.get(path) ?? build(path, read(path));
  built.set(path, program);
  return program;
}

/** The file of ours a module is, null for a library's. */
function fileOf(module: string, from: string) {
  try {
    const at = module.startsWith("@/")
      ? Bun.resolveSync(`./src/${module.slice(2)}`, join(ROOT, "apps/mobile"))
      : Bun.resolveSync(module, dirname(join(ROOT, from)));
    return at.includes("node_modules") || !/\.tsx?$/.test(at) ? null : at.slice(ROOT.length + 1);
  } catch {
    return null;
  }
}

/** Whether what a name holds (or its `member`) is a function that stays on the app's own thread. */
function isPlain(name: string, member: string | null, scope: Scope, path: string): boolean {
  const held = scope.getBinding(name);
  // A worklet's own hold of it, from the worklet around it.
  if (held?.kind === "param" && isFactory(held.scope.path.parent))
    return isPlain(name, member, held.scope.parent, path);
  const at = held?.path;
  if (at?.isFunctionDeclaration()) return !member;
  if (at?.isVariableDeclarator() && at.get("id").isIdentifier())
    return plainValue(at.node.init, member, at.scope, path);
  const from = at?.parentPath;
  if (!from?.isImportDeclaration()) return false;
  const file = fileOf(from.node.source.value, path);
  if (!file) return false;
  if (at?.isImportNamespaceSpecifier()) return member !== null && exportsPlain(file, member, null);
  const taken = at?.isImportSpecifier() ? at.node.imported : null;
  return exportsPlain(file, taken ? ("name" in taken ? taken.name : taken.value) : "default", member);
}

/** The libraries whose functions run on the UI thread. */
const ON_UI =
  /^(?:react-native-(?:reanimated|worklets|gesture-handler|keyboard-controller)|@shopify\/react-native-skia)$/;
/** What an array, a text or a shared value answers to on either thread. */
const isData = (member: string) => [[], "", 0, new Map()].some((one) => member in Object(one)) || member === "modify";

/** Whether what a worklet calls was handed over on the app's thread: a prop, a state's setter, what a hook, a library or another call gives. */
function isHanded(name: string, member: string | null, scope: Scope, path: string): boolean {
  const held = scope.getBinding(name);
  if (!held || (member && isData(member))) return false;
  if (held.kind === "param")
    return !isFactory(held.scope.path.parent) || isHanded(name, member, held.scope.parent, path);
  const from = held.path.parentPath;
  if (from?.isImportDeclaration()) return !fileOf(from.node.source.value, path) && !ON_UI.test(from.node.source.value);
  if (!held.path.isVariableDeclarator()) return false;
  const { init } = held.path.node;
  if (init?.type === "Identifier") return isHanded(init.name, member, held.path.scope, path);
  if (init?.type === "MemberExpression" && init.object.type === "Identifier")
    return isHanded(init.object.name, null, held.path.scope, path);
  // `useCallback` hands on what it is given, which `plainValue` reads.
  if (init?.type !== "CallExpression" || !("name" in init.callee) || /Callback$/.test(init.callee.name)) return false;
  const hook = held.path.scope.getBinding(init.callee.name)?.path.parentPath;
  return !hook?.isImportDeclaration() || !ON_UI.test(hook.node.source.value);
}

function plainValue(value: t.Node | null | undefined, member: string | null, scope: Scope, path: string): boolean {
  if (!value) return false;
  if (value.type === "Identifier") return isPlain(value.name, member, scope, path);
  if (value.type === "TSAsExpression" || value.type === "TSSatisfiesExpression")
    return plainValue(value.expression, member, scope, path);
  if (value.type === "ObjectExpression" && member) {
    const own = value.properties.find((p) => "key" in p && "name" in p.key && p.key.name === member);
    return own?.type === "ObjectMethod" || (own?.type === "ObjectProperty" && plainValue(own.value, null, scope, path));
  }
  if (member) return false;
  if (value.type === "ConditionalExpression")
    return [value.consequent, value.alternate].some((one) => plainValue(one, null, scope, path));
  // `useCallback` and the like hand the function on.
  if (value.type === "CallExpression" && "name" in value.callee && /^use[A-Z]/.test(value.callee.name))
    return /Callback$/.test(value.callee.name) && plainValue(value.arguments[0], null, scope, path);
  return value.type === "ArrowFunctionExpression" || value.type === "FunctionExpression";
}

function exportsPlain(path: string, name: string, member: string | null): boolean {
  const program = file(path);
  for (const { node } of program.get("body")) {
    if (node.type === "ExportAllDeclaration") {
      const file = fileOf(node.source.value, path);
      if (file && exportsPlain(file, name, member)) return true;
    }
    if (node.type === "ExportDefaultDeclaration" && name === "default")
      return (
        node.declaration.type === "FunctionDeclaration" || plainValue(node.declaration, member, program.scope, path)
      );
    if (node.type !== "ExportNamedDeclaration") continue;
    for (const one of node.specifiers) {
      if (one.type !== "ExportSpecifier" || !("name" in one.exported) || one.exported.name !== name) continue;
      const file = node.source && fileOf(node.source.value, path);
      return file ? exportsPlain(file, one.local.name, member) : isPlain(one.local.name, member, program.scope, path);
    }
  }
  const own = program.scope.getBinding(name)?.path.findParent((p) => p.isProgram() || p.isExportNamedDeclaration());
  return own?.isExportNamedDeclaration() ? isPlain(name, member, program.scope, path) : false;
}

const isFactory = (node: t.Node) => node.type === "CallExpression" && node.callee.type === "FunctionExpression";

/** Whether a worklet is a callback of a gesture that asks for the app's thread (`runOnJS: true`): compiled as one all the same. */
const staysOnApp = (factory: NodePath) => {
  const gesture = factory.parentPath?.parentPath?.parentPath?.node;
  return (
    gesture?.type === "ObjectExpression" &&
    gesture.properties.some(
      (one) =>
        one.type === "ObjectProperty" &&
        "name" in one.key &&
        one.key.name === "runOnJS" &&
        one.value.type === "BooleanLiteral" &&
        one.value.value,
    )
  );
};

/** The plain functions a file's worklets call or pass on, save those they send back to the app's thread. */
function strays(path: string, program = file(path)) {
  const found = new Set<string>();
  program.traverse({
    AssignmentExpression(assigned) {
      const { left, right } = assigned.node;
      if (left.type !== "MemberExpression" || !("name" in left.property) || left.property.name !== "__closure") return;
      const factory = assigned.getFunctionParent();
      if (!factory || right.type !== "ArrayExpression" || staysOnApp(factory)) return;
      for (const held of right.elements) {
        if (held?.type !== "Identifier") continue;
        for (const use of factory.scope.getBinding(held.name)?.referencePaths ?? []) {
          const parent = use.parentPath;
          // Handed to this worklet, or to one inside it, which is read on its own.
          if (parent?.isArrayExpression() && (parent.parent === assigned.node || isFactory(parent.parent))) continue;
          const of = parent?.isMemberExpression({ computed: false }) && use.key === "object" ? parent : null;
          const whole = of ?? use;
          const call = whole.parentPath;
          if (
            whole.key === 0 &&
            call?.isCallExpression() &&
            "name" in call.node.callee &&
            /^(scheduleOnRN|runOnJS)$/.test(call.node.callee.name)
          )
            continue;
          const member = of && "name" in of.node.property ? String(of.node.property.name) : null;
          const called = whole.key === "callee" && isHanded(held.name, member, factory.scope.parent, path);
          if (called || isPlain(held.name, member, factory.scope.parent, path))
            found.add(`${path}: ${held.name}${member ? `.${member}` : ""}`);
        }
      }
    },
  });
  return [...found];
}

test("what runs on the UI thread calls only worklets: a plain function of the app's crashes it there", () => {
  const moving = SOURCES.filter(({ text }) =>
    /worklet|useAnimated|useDerived|useFrameCallback|Gesture|with(Timing|Spring|Decay)/.test(text),
  );
  // It reads the app.
  expect(moving.length).toBeGreaterThan(100);
  expect(moving.flatMap(({ path }) => strays(path))).toEqual([]);
}, 30_000);

const DRAG = (body: string) => `
  import { haptics as taps } from "@/ui/haptics";
  import * as nav from "@/lib/nav";
  import { router } from "expo-router";
  import { useAnimatedRef, useSharedValue } from "react-native-reanimated";
  const plain = (n: number) => n;
  const fine = (n: number) => { "worklet"; return n; };
  export function Card({ onDone, ...rest }: { onDone: () => void; onDrop: () => void }) {
    const [, setOpen] = useState(false);
    const [, send] = useReducer(reduce, 0);
    const { t } = useTranslation();
    const toast = useToast();
    const latest = useRef(onDone);
    const list = useAnimatedRef();
    const x = useSharedValue(0);
    const either = rest.onDrop ? () => 1 : null;
    const made = useMemo(() => () => 1, []);
    const drop = rest.onDrop;
    const later = debounce(onDone, 100);
    const inside = (n: number) => n;
    const kept = useCallback((n: number) => n, []);
    const moved = { settle: () => 1, glide() {}, ease: (n: number) => { "worklet"; return n; } };
    ${body}
  }`;
const PAN = (body: string) => DRAG(`usePanGesture({ onUpdate: (e) => { ${body} } });`);

test.each([
  ["a function of the file", PAN("plain(e.x)"), ["plain"]],
  ["one made inside the component", PAN("inside(e.x)"), ["inside"]],
  ["one kept with useCallback", PAN("kept(e.x)"), ["kept"]],
  ["a method of an object", PAN("moved.settle(); moved.glide()"), ["moved.settle", "moved.glide"]],
  ["one taken from another file under another name", PAN("taps.firm()"), ["taps.firm"]],
  ["one of a whole module", PAN("nav.pushOnce(e.x)"), ["nav.pushOnce"]],
  ["one handed on instead of called", PAN("[e.x].map(plain)"), ["plain"]],
  ["one called by a worklet inside a worklet", PAN("const f = () => { 'worklet'; plain(1); }; f();"), ["plain"]],
  ["one an animated style calls", DRAG("useAnimatedStyle(() => ({ top: plain(1) }));"), ["plain"]],
  ["one an animation calls as it ends", DRAG("withTiming(1, {}, () => inside(1));"), ["inside"]],
  ["one the builder's gestures call", DRAG("Gesture.Pan().minDistance(4).onUpdate((e) => kept(e.x));"), ["kept"]],
  ["one a reaction calls", DRAG("useAnimatedReaction(() => 1, (n) => plain(n));"), ["plain"]],
  ["one a frame's callback calls", DRAG("useFrameCallback(() => plain(1));"), ["plain"]],
  ["one sent to the UI thread", DRAG("scheduleOnUI(() => { plain(1); });"), ["plain"]],
  ["a state's setter", PAN("setOpen(true)"), ["setOpen"]],
  ["a reducer's dispatch", PAN("send(1)"), ["send"]],
  ["a prop", PAN("onDone(); rest.onDrop(); drop()"), ["onDone", "rest.onDrop", "drop"]],
  ["what a hook gives", PAN("t('a'); toast({}); made()"), ["t", "toast", "made"]],
  ["what another call made", PAN("later()"), ["later"]],
  ["a function kept in a ref", PAN("latest.current()"), ["latest.current"]],
  ["one or another", PAN("either?.()"), ["either"]],
  ["the router", PAN("router.back()"), ["router.back"]],
  ["a shared value and a list's ref", PAN("x.set(x.get() + 1); list()"), []],
  ["a setter sent back to the app's thread", PAN("scheduleOnRN(setOpen, true); scheduleOnRN(rest.onDrop)"), []],
  ["one sent back to the app's thread", PAN("scheduleOnRN(plain, e.x); scheduleOnRN(moved.settle)"), []],
  ["a worklet", PAN("fine(e.x); moved.ease(e.x); withTiming(1, {}, () => { scheduleOnRN(plain, 1); })"), []],
  ["a gesture kept on the app's thread", DRAG("usePanGesture({ runOnJS: true, onUpdate: () => plain(1) });"), []],
  [
    "an animation's end in a gesture kept there",
    DRAG("usePanGesture({ runOnJS: true, onUpdate: () => { withTiming(1, {}, () => plain(1)); } });"),
    ["plain"],
  ],
  ["a gesture that may leave it", DRAG("usePanGesture({ runOnJS: false, onUpdate: () => plain(1) });"), ["plain"]],
  ["a plain function on the app's own thread", DRAG("onDone(); plain(1);"), []],
])("%s", (_, code, found) => {
  const path = "apps/mobile/src/ui/Toast.tsx";
  expect(strays(path, build(path, code))).toEqual(found.map((name) => `${path}: ${name}`));
});

test("nobody writes where the keyboard stands but its library, or zeros once it is gone: the dock floated over the keys", () => {
  const writes = SOURCES.flatMap(({ path, text }) =>
    [...text.matchAll(/^.*\bkeyboard\w*\.(?:height|progress)\.(?:value = |set\()(?!0\b).*$/gm)].map(
      (m) => `${path}: ${m[0].trim()}`,
    ),
  );
  expect(writes).toEqual([]);
});
