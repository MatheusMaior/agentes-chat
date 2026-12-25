import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import appConfig, { LEGACY_REDIRECTS } from "../app.config";

const APP = join(import.meta.dir, "..", "app");

describe("legacy routes", () => {
  test("the old Threads tab goes to its pushed list", () => {
    expect(LEGACY_REDIRECTS).toEqual([{ source: "/threads", destination: "/conversations/threads" }]);
    expect(existsSync(join(APP, "(app)", "(main)", "conversations", "[kind].tsx"))).toBe(true);
  });

  test("Conversas is the app's `/` and no redirect shadows a real route", () => {
    expect(existsSync(join(APP, "(app)", "(main)", "(tabs)", "(chats)", "index.tsx"))).toBe(true);
    for (const r of LEGACY_REDIRECTS) {
      const name = r.source.slice(1);
      expect(existsSync(join(APP, `${name}.tsx`))).toBe(false);
      expect(existsSync(join(APP, "(app)", `${name}.tsx`))).toBe(false);
      expect(existsSync(join(APP, "(app)", "(main)", `${name}.tsx`))).toBe(false);
      expect(existsSync(join(APP, "(app)", "(main)", "(tabs)", name))).toBe(false);
    }
  });

  test("the expo-router plugin carries them", () => {
    // biome-ignore lint/suspicious/noExplicitAny: the config's own type is loose here.
    const config = appConfig({ config: {} } as any);
    const router = config.plugins?.find((p) => Array.isArray(p) && p[0] === "expo-router");
    expect(router).toEqual(["expo-router", { redirects: LEGACY_REDIRECTS }]);
  });
});
