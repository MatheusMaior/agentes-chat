import { expect, test } from "bun:test";
import { join, relative } from "node:path";
import { en } from "../src";
import { leaves } from "./leaves";
import { sourceFiles } from "./maker-words";

const REPO = join(import.meta.dir, "..", "..", "..");
const SERVER = ["packages/engine/src", "apps/server/src", "packages/client/src"].map((d) => join(REPO, d));

// `serverText` takes any string and answers the key itself when no language has it: nothing else catches a key that a
// clean-up of the apps' words removed.
test("every key the server writes words from exists", async () => {
  const keys = new Set(leaves(en).map(([key]) => key.replace(/_(zero|one|two|few|many|other)$/, "")));
  const missing: string[] = [];
  let found = 0;
  for (const root of SERVER)
    for (const file of sourceFiles(root, /\.ts$/))
      for (const [, key] of (await Bun.file(file).text()).matchAll(/\bserverText\(\s*[^;]*?,\s*"([\w.]+)"/g)) {
        found++;
        if (key && !keys.has(key)) missing.push(`${relative(REPO, file)}: ${key}`);
      }
  expect(missing).toEqual([]);
  expect(found).toBeGreaterThan(60);
});
