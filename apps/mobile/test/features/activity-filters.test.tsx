import { expect, test } from "bun:test";
import { ATLAS_ID, asked, controls, ENG_ID, on, phone, press, pull, seedState, show, words } from "../render";
import { approval, notification } from "./fixtures";

const { ActivityScreen } = await import("../../src/features/activity/ActivityScreen");

const FILTERS = ["All", "Waiting for you", "Mentions", "Unread", "Decided requests", "Agent improvements", "Done"];

/** One unread mention, a request that waits and two decided ones, the older first. */
function inbox() {
  const state = seedState();
  const decided = (id: string, status: "approved" | "refused", hours: number) =>
    approval({
      id,
      status,
      agentId: ATLAS_ID,
      decidedByUserId: "u-walter",
      decidedAt: new Date(Date.now() - hours * 3_600_000).toISOString(),
      canDecide: false,
    });
  state.approvals = [
    decided("old", "refused", 50),
    decided("new", "approved", 1),
    approval({ id: "waits", agentId: ATLAS_ID }),
  ];
  state.notifications = [
    notification({ id: "n1", source: { channelId: ENG_ID }, actors: [{ type: "user", id: "u-joao" }] }),
  ];
  return state;
}

test("the filters are the bar's menu, none left out, with what acts on the whole list under them", async () => {
  const state = inbox();
  await show(<ActivityScreen />, { state });
  expect(controls().filter((c) => FILTERS.includes(c))).toEqual([]);
  await press("Filter notifications");
  const menu = controls();
  const at = menu.indexOf("Filter notifications") + 1;
  expect(menu.slice(at, at + FILTERS.length + 2)).toEqual([...FILTERS, "Mark all as read", "Clear all"]);
  await press("Mark all as read");
  expect(asked(state, "notifications.readAll")).toHaveLength(1);
  await press("Filter notifications");
  await press("Clear all");
  expect(asked(state, "notifications.doneAll")).toHaveLength(1);
  await press("Filter notifications");
  await press("Decided requests");
  expect(phone.params).toEqual({ filter: "requests" });
});

test("the decided requests are their own list: how each ended, the newest first, none that still waits", async () => {
  await show(<ActivityScreen />, { state: inbox(), params: { filter: "requests" } });
  const rows = controls().filter((c) => c.startsWith("Atlas"));
  // The approved one runs after the request that still waits.
  expect(rows.map((r) => r.split(" · ").at(-1))).toEqual(["In line", "Refused"]);
  expect(words()).not.toContain("João");
  await press(/In line/);
  expect(phone.opened).toEqual(["/approval/new"]);
});

test("of what waits, one settled elsewhere goes, and the last one left is the very row it was", async () => {
  const waits = (id: string, text: string) =>
    notification({ id, waiting: true, source: { channelId: ENG_ID }, latest: { text } });
  const state = seedState();
  state.notifications = [waits("n1", "Which photo?"), waits("n2", "Which price?")];
  await show(<ActivityScreen />, { state });
  const [stays] = on().getAllByText(/Which price/);
  state.notifications = state.notifications.filter((n) => n.id === "n2");
  await pull();
  expect(words()).not.toContain("Which photo?");
  expect(stays?.isConnected).toBe(true);
});

test("a routine whose agent's AI can't run on its computer says so, never that it waits for the computer", async () => {
  const state = seedState();
  const stalled = (id: string, latest: object) =>
    notification({
      id,
      kind: "routine_stalled",
      source: { routineId: id, machineId: "mac-1", label: id },
      actors: [{ type: "agent", id: ATLAS_ID }],
      latest: { title: id, text: "Studio Mac", ...latest },
    });
  state.notifications = [stalled("Backup", {}), stalled("Digest", { reason: "waiting_ai" })];
  await show(<ActivityScreen />, { state });
  expect(words().split("Routine waiting for the computer")).toHaveLength(2);
  expect(words().split("Waiting: the agent's AI can't run on the computer")).toHaveLength(2);
});
