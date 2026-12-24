import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** A screen of its own, where nothing comes under the scroller: a code card's full screen, a consultation's choices. */
const NOT_IN_A_MESSAGE = ["CodeCard.tsx styles.sheetBody", "ConsultationScreen.tsx styles.pad"];

/** The sideways scrollers a source draws, always or on a condition, and whether each is kept from growing. */
const sideways = (source: string) =>
  source.split(/<(?=[A-Z])/).flatMap((element) => {
    if (!/^[\w.]+[^<]*?\shorizontal(?!=\{false\})[\s>=/]/.test(element)) return [];
    const [, style = ""] = /\sstyle=\{([^}]*)\}/.exec(element) ?? [];
    const names = [...style.matchAll(/styles\.(\w+)/g)].map(([, name]) => name);
    const still = names.some((name) => new RegExp(`\\b${name}: \\{[^}]*flexGrow: 0\\b`).test(source));
    return [{ still, name: /contentContainerStyle=\{([^}]*)\}/.exec(element)?.[1] ?? style }];
  });

test("a sideways scroller in a message never grows downward", () => {
  // React Native's scroll view takes `flexGrow: 1`: inside a message it grew into the row's height on every layout, an
  // empty block under the words that never ended.
  const chat = join(import.meta.dir, "../../src/features/chat");
  const all = [...new Bun.Glob("**/*.tsx").scanSync(chat)].flatMap((file) =>
    sideways(readFileSync(join(chat, file), "utf8")).map((one) => ({ ...one, name: `${file} ${one.name}` })),
  );
  const grows = all.filter((one) => !one.still).map((one) => one.name);
  expect(grows.sort()).toEqual(NOT_IN_A_MESSAGE);
  expect(all.length - grows.length).toBeGreaterThan(2);
});

test.each([
  ["always", "<ScrollView horizontal>", 1],
  ["on a condition", "<ScrollView horizontal={wide} style={styles.box}>", 1],
  ["with nothing after it", "<FlatList data={files} horizontal />", 1],
  ["never", "<ScrollView horizontal={false}>", 0],
])("a scroller that goes sideways %s is found (%p)", (_, element, found) => {
  expect(sideways(`<View>${element}`)).toHaveLength(found);
});
