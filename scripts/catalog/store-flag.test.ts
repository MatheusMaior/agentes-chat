import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

test("no store build names the made-up workspace's flag", () => {
  const workflows = join(import.meta.dir, "../../.github/workflows");
  const naming = readdirSync(workflows).filter((f) =>
    readFileSync(join(workflows, f), "utf8").includes("EXPO_PUBLIC_PICTURES"),
  );
  // ci.yml sets it only to see it refused.
  expect(naming.filter((f) => f !== "ci.yml")).toEqual(["phone-timing.yml"]);
});
