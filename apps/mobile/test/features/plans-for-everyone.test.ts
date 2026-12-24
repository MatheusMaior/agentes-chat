import { expect, test } from "bun:test";
import { notificationHref } from "../../src/features/links/logic";

/*
 * The phone's side of plans that serve the whole workspace (ADR 0059 §3, amended 2026-11-12), a Vault key a routine
 * may use (ADR 0144 §2) and a new address on the same account: the same choices as the web.
 */

test("a plan that serves more people opens IA e uso on the accounts, where its owner changes whom it serves", () => {
  expect(notificationHref({ kind: "plan_serves", source: { accountId: "a1" } })).toBe("/ai-accounts");
});
