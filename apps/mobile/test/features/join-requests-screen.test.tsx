import { expect, test } from "bun:test";
import type { JoinRequest } from "@agenteschat/client";
import { on, phone, press, pull, seedState, show, words } from "../render";

const { default: JoinRequestsRoute } = await import("../../app/(app)/(main,sheet)/join-requests");

const request = (id: string, name: string): JoinRequest => ({
  id,
  name,
  email: `${id}@example.com`,
  note: null,
  verified: true,
  link: null,
  createdAt: "2026-01-05T12:00:00.000Z",
  expiresAt: "2036-01-05T12:00:00.000Z",
});

test("the request tapped comes first, a pull reads them again, and a card's choices open over the screen", async () => {
  const state = seedState({ joinRequests: [request("nina", "Nina"), request("otis", "Otis")] });
  await show(<JoinRequestsRoute />, { state, params: { request: "otis" } });
  expect(words()).toMatch(/Otis.*Nina/);
  state.calls.length = 0;
  await pull();
  expect(state.calls.map((call) => call.method).sort()).toEqual(["joinRequests.list", "roles.list"]);
  await press(on().getAllByRole("button", { name: "Role" })[0] as HTMLElement);
  expect(phone.opened).toEqual([{ pathname: "/invite-pick", params: { draft: "request:otis", what: "cargo" } }]);
});
