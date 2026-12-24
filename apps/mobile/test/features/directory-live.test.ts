import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { applyWorkspaceEvent, keys } from "@agenteschat/client";
import { QueryClient } from "@tanstack/react-query";

const src = (f: string) => readFileSync(new URL(`../../src/${f}`, import.meta.url), "utf8");

test("the phone hears the team and the channels change, whatever screen is open", () => {
  const events = src("features/shared/userEvents.ts");
  expect(events).toContain("applyWorkspaceEvent(qc, orgId, event)");
  const qc = new QueryClient();
  const lists = [keys.agents("o1"), keys.channels("o1"), keys.dms("o1"), keys.roster("o1", "c1")];
  for (const key of lists) qc.setQueryData(key, []);
  applyWorkspaceEvent(qc, "o1", { type: "agents.changed" });
  applyWorkspaceEvent(qc, "o1", { type: "channels.changed" });
  for (const key of lists) expect(qc.getQueryState(key)?.isInvalidated).toBe(true);
});
