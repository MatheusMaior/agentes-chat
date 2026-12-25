import { expect, test } from "bun:test";
import { show, words } from "../render";

const { ConnectorsScreen } = await import("../../src/features/connectors/ConnectorsScreen");
const { TeamScreen } = await import("../../src/features/team/TeamScreen");

const refused = async () => {
  throw new Error("offline");
};

test("a list that didn't load is not an empty one: Apps offers Try again, Team counts no people", async () => {
  await show(<ConnectorsScreen />, { server: (api) => void Object.assign(api.connectors, { list: refused }) });
  expect(words()).toContain("Try again");
  await show(<TeamScreen />, { server: (api) => void Object.assign(api.orgs, { members: refused }) });
  expect(words()).toContain("agents");
  expect(words()).not.toContain("0 people");
});
