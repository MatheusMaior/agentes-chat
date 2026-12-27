import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import root from "../../../package.json";
import app from "../package.json";

/**
 * Expo's libraries come with their Android code already compiled, and Gradle takes that unless the app asks for the
 * source: a patch to the source alone changes nothing in the app, and nothing says so.
 */
test("an Expo library whose Android code is patched is built from source", async () => {
  const compiled = async (name: string) => {
    const config = Bun.file(join(import.meta.dir, "../node_modules", name, "expo-module.config.json"));
    return (await config.exists()) && Boolean((await config.json()).android?.publication);
  };
  const patched: string[] = [];
  for (const [versioned, patch] of Object.entries(root.patchedDependencies)) {
    const name = versioned.slice(0, versioned.lastIndexOf("@"));
    const changes = readFileSync(join(import.meta.dir, "../../..", patch), "utf8").includes("\n+++ b/android/src/");
    if (changes && (await compiled(name))) patched.push(name);
  }
  expect(patched).toContain("expo-notifications");
  expect(app.expo.autolinking.android.buildFromSource).toEqual(expect.arrayContaining(patched));
});
