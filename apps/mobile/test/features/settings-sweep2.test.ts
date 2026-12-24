import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ownOptionsOf } from "../main-stack";

test("requests to join are a pushed screen, so each card's choices push over it", () => {
  // Out of the sheets: a choice pushed from a sheet would land under it, or close it with the card's draft.
  const sheets = readFileSync(join(import.meta.dir, "..", "..", "app", "(app)", "_layout.tsx"), "utf8");
  expect(sheets).not.toContain('name="join-requests"');
  expect(ownOptionsOf("join-requests")).toBeNull();
});
