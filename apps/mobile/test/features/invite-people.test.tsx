import { describe, expect, test } from "bun:test";
import { ApiError, type InviteLink } from "@agenteschat/client";
import { INVITE_LINK_DEFAULTS } from "@agenteschat/client/lib/invite-start";
import {
  asked,
  controls,
  ORG_ID,
  phone,
  press,
  pressAction,
  pressable,
  seedState,
  settle,
  show,
  type,
  words,
} from "../render";

const { InvitePeopleScreen } = await import("../../src/features/members/InvitePeople");
const { MembersPage } = await import("../../src/features/members/MembersPage");
const { RoleScreen } = await import("../../src/features/roles/RoleScreen");

test("a person's roles open from their row, and a role's menu invites people with it", async () => {
  await show(<MembersPage />);
  await pressAction("João", "Roles");
  expect(phone.opened).toHaveLength(1);
  expect(JSON.stringify(phone.opened)).toContain("u-joao");
  await show(<RoleScreen roleId="role-admin" />);
  await press("Admin");
  await press("Invite with this role");
  expect(phone.opened).toEqual([{ pathname: "/invite-people", params: { role: "role-admin" } }]);
});

test("inviting with a role sends it, to the address still in the field too", async () => {
  const { state } = await show(<InvitePeopleScreen />, { params: { role: "role-admin" } });
  await type("To", "ana@example.com ");
  await type("To", "bruno@example.com");
  await press("Invite 2 people");
  expect(asked(state, "orgs.inviteMany")).toMatchObject([
    [ORG_ID, { emails: ["ana@example.com", "bruno@example.com"], roleIds: ["role-admin"] }],
  ]);
});

describe("the workspace's link", () => {
  const URL = "https://chat.example.com/invite/made-up";
  const LISTED: InviteLink = {
    id: "link-1",
    url: URL,
    expiresAt: "2027-01-05T12:00:00.000Z",
    createdAt: "2026-12-01T12:00:00.000Z",
    createdBy: null,
    waiting: 0,
  };
  const RENEWED = { id: "link-1", url: URL, expiresAt: "2027-01-21T12:00:00.000Z" };
  const COPY = ["Copy link", "Share the link"];
  /** Opens "Link", its workspace's link already listed or not, the server renewing it as `renewal` says. */
  const open = async (renewal: () => Promise<typeof RENEWED>, listed = [LISTED]) => {
    const state = seedState();
    state.inviteLinks = listed;
    const sent: unknown[] = [];
    await show(<InvitePeopleScreen />, {
      state,
      server: (api) => {
        api.invites.createLink = async (...input) => {
          sent.push(input);
          return renewal();
        };
      },
    });
    await press("Link");
    return sent;
  };
  const copyable = () => COPY.map((name) => pressable(name) !== null);
  /** The address as drawn, without the joiners that keep it from breaking at a hyphen. */
  const said = () =>
    words()
      .replace(/\u200b/g, "")
      .replace(/\u2011/g, "-");

  test("listed, it may be off by now: shown at once, copied and shared once the server renews it", async () => {
    const renewal = Promise.withResolvers<typeof RENEWED>();
    const sent = await open(() => renewal.promise);
    expect(said()).toContain(URL);
    expect(words()).toContain("Works until Jan 5");
    expect(copyable()).toEqual([false, false]);
    renewal.resolve(RENEWED);
    await settle();
    expect(words()).toContain("Works until Jan 21");
    // Only the defaults renew it to 30 days: an empty ask gives it back as it is.
    expect(sent).toEqual([[ORG_ID, INVITE_LINK_DEFAULTS]]);
    await press("Copy link");
    expect(phone.copied).toEqual([URL]);
  });

  test("a renewal refused takes the listed address away and says why", async () => {
    await open(async () => {
      throw new ApiError(500, "internal", "Down");
    });
    expect(said()).not.toContain(URL);
    expect(words()).toContain("Couldn't make the link.");
    expect(controls()).toContain("Make a link");
  });

  test("none yet: nothing to copy or to make while the first one is on its way", async () => {
    await open(() => new Promise(() => {}), []);
    expect(copyable()).toEqual([false, false]);
    expect(controls()).not.toContain("Make a link");
    expect(words()).not.toContain("Make the link to copy it");
  });
});
