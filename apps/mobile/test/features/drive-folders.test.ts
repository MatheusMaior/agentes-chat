import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const APP = join(import.meta.dir, "../../app");

/** Every route file's address, as expo-router reads it: groups and `index` left out, a dynamic segment as `[x]`. */
function routePaths(): Map<string, string[]> {
  const paths = new Map<string, string[]>();
  for (const file of readdirSync(APP, { recursive: true, encoding: "utf8" })) {
    const name = file.split("/").at(-1) ?? "";
    if (!/\.tsx?$/.test(name) || name.startsWith("_layout") || name.startsWith("+")) continue;
    const segments = file
      .replace(/\.tsx?$/, "")
      .split("/")
      .filter((s) => !/^\(.*\)$/.test(s));
    if (segments.at(-1) === "index") segments.pop();
    const path = `/${segments.join("/")}`.replace(/\[[^\]]+\]/g, "[x]");
    paths.set(path, [...(paths.get(path) ?? []), file]);
  }
  return paths;
}

test("no address of the app has two screens, and the Drive's is its tab's", () => {
  const paths = routePaths();
  expect(paths.get("/drive")).toEqual([join("(app)", "(main,sheet)", "(tabs)", "drive", "index.tsx")]);
  expect([...paths].filter(([, files]) => files.length > 1)).toEqual([]);
});
