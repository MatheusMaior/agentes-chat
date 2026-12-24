import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inboxListFilter } from "@agenteschat/client/lib/notifications";
import { activityFilter } from "../src/features/activity/logic";

const src = (path: string) => readFileSync(join(import.meta.dir, "..", path), "utf8");

describe("what a launch leaves for after its first screen", () => {
  test("Metro requires a module where it is first used; what must run first is kept in order", () => {
    const metro = src("metro.config.js");
    expect(metro).toContain(
      "transform: { experimentalImportSupport: true, inlineRequires: true, nonInlinedRequires: NOT_INLINED },",
    );
    for (const name of [
      '"react"',
      '"react-native"',
      '"react-native-gesture-handler"',
      '"react-native-reanimated"',
      '"react-native-worklets"',
    ])
      expect(metro.slice(metro.indexOf("const NOT_INLINED"))).toContain(name);
  });

  test("every history view of the Inbox reads the list read ahead after the launch; Waiting has its own", () => {
    for (const param of [undefined, "all", "requests", "proposals"])
      expect(inboxListFilter(activityFilter(param))).toBe("all");
    expect(inboxListFilter(activityFilter("waiting"))).toBe("waiting");
  });
});
