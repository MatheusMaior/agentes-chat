import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { notificationHref, notificationWebPath, waitingHref } from "../../src/features/links/logic";
import { notification } from "./fixtures";

const found = (reason: string, source = {}) =>
  notification({
    id: "n1",
    kind: "team_watch",
    waiting: true,
    source,
    latest: { reason, names: ["X"], text: "stored" },
  });

test("what the right hand found opens where it is fixed", () => {
  expect(waitingHref(found("sign_in"))).toBe("/ai-accounts");
  expect(waitingHref(found("computer", { machineId: "m1" }))).toBe("/settings/devices/m1");
  expect(notificationHref(found("sign_in"))).toBe("/ai-accounts");
  expect(notificationHref(found("sign_in_soon"))).toBe("/ai-accounts");
  for (const reason of ["connector", "mailbox"]) expect(notificationHref(found(reason))).toBe("/connectors");
  expect(notificationHref(found("budget_out", { agentId: "a1" }))).toBe("/agent/a1");
  expect(notificationHref(found("budget_low"))).toBe("/usage");
  expect(notificationHref(found("computer", { machineId: "m1" }))).toBe("/settings/devices/m1");
  expect(notificationHref(found("computer"))).toBe("/settings/devices");
});

test("a database is reconnected on the web: no screen here, so the tap opens its page there", () => {
  const n = found("database");
  expect(waitingHref(n)).toBeNull();
  expect(notificationHref(n)).toBeNull();
  expect(notificationWebPath(n, "o1")).toBe("/org/o1/settings/connectors");
});

test("a cause this build does not know opens nothing, here or on the web", () => {
  const n = found("something_new");
  expect(waitingHref(n)).toBeNull();
  expect(notificationHref(n)).toBeNull();
  expect(notificationWebPath(n, "o1")).toBeNull();
});

test("the phone says the problem itself, once, and its row opens the way out", () => {
  const read = (f: string) => readFileSync(new URL(`../../src/features/${f}`, import.meta.url), "utf8");
  // The title of the row, the card and the island: the cause's sentence in the reader's language, the server's own
  // for a cause this build doesn't know.
  const title = read("activity/noticeTitle.ts");
  expect(title).toContain("const problem = teamWatchLine(t, n);");
  // Nothing under the title says it again, in the list or on the island.
  const screen = read("activity/ActivityScreen.tsx");
  // An agent paused on its budget says its line in the title too.
  expect(screen).toMatch(/n\.kind === "team_watch" \|\| n\.kind === "budget_paused"\s+\? ""/);
  expect(read("island/NoticeIsland.tsx")).toContain(
    'n.kind === "team_watch" || n.kind === "budget_paused" ? "" : noticeLine(',
  );
  // What waits is a row of the list with no button of its own (ADR 0218 §6): the row says the cause's sentence and a
  // tap opens where it is fixed, on the web when the app has no screen for it.
  const row = screen.slice(screen.indexOf("function WaitingRow("), screen.indexOf("function DecidedRequests("));
  expect(row).toContain("const found = teamWatchOf(n);");
  expect(row).toContain('card.kind === "limit" || found');
  expect(row).toContain("const href = waitingHref(n, ai);");
  expect(row).toContain("const web = href ? null : notificationWebPath(n, orgId);");
  expect(row).toContain("onPress={href || web ? open : undefined}");
  expect(row).not.toContain("<Button");
  expect(row).not.toContain("found?.act");
});
