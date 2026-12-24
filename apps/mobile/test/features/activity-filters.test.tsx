import { expect, test } from "bun:test";
import { ATLAS_ID, asked, controls, ENG_ID, phone, press, seedState, show, words } from "../render";
import { approval, notification } from "./fixtures";

const { ActivityScreen } = await import("../../src/features/activity/ActivityScreen");

const FILTERS = ["All", "Waiting on you", "Mentions", "Unread", "Decided requests", "Agent improvements", "Done"];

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
