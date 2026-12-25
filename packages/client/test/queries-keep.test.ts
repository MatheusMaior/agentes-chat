import { expect, test } from "bun:test";

/*
 * A query keyed on what the person is choosing (a model, a phrase, a filter) that drops its data while the next answer
 * loads swaps its content for a loader and back: the screen jumps. These keep the previous answer until the new one comes.
 */
const KEEP_PREVIOUS = ["useSetupPreview", "useRuleParse", "useProblemReportPreview", "useApps"];

const read = (file: string) => Bun.file(new URL(`../src/api/${file}`, import.meta.url).pathname).text();
const source = (await Promise.all(["queries.ts", "apps.ts"].map(read))).join("\n");

/** The body of the exported hook `name`, up to the next export. */
const hook = (name: string) => {
  const at = source.search(new RegExp(`export (const|function) ${name}\\b`));
  expect(at).toBeGreaterThanOrEqual(0);
  const next = source.slice(at + 1).search(/\nexport /);
  return source.slice(at, next < 0 ? undefined : at + 1 + next);
};

test("a query keyed on the person's choice keeps its previous data while the next loads", () => {
  for (const name of KEEP_PREVIOUS) expect(hook(name)).toMatch(/placeholderData: \((\w+)\) => \1,/);
});
