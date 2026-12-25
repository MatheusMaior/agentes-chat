import type { Agent, Channel, OrgRole } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { ATLAS_ID, type FakeState, seedRoles } from "../../test/fake-api";
import { ORG_ID } from "../app";
import { dialogOpen, onPage, openMenu, openMenuInView, press } from "../plays";
import { settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/Role page",
  parameters: {
    covers: {
      route: "/org/$orgId/settings/roles/$roleId",
      files: [
        "components/roles/RolesSection.tsx",
        "components/roles/RolePermissions.tsx",
        "components/roles/RoleChannels.tsx",
        "components/roles/RolePeople.tsx",
        "components/roles/RoleDialogs.tsx",
        "components/roles/WhoDialogs.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const SUPPORT = "role-support";
const FINANCE = "role-finance";

/**
 * Acme with Admin, Support (approves actions, invites people) and Finance (sees costs) besides everyone's; Carla and
 * Diego hold Support, Nina Finance. Private #support is limited to Support, #board is invite only; Atlas answers only
 * João, who is responsible for it.
 */
function withRoles(state: FakeState): FakeState {
  const [admin, everyone] = seedRoles() as [OrgRole, OrgRole];
  const custom = { ...admin, hoist: false };
  state.roles = [
    admin,
    {
      ...custom,
      id: SUPPORT,
      name: "Support",
      icon: "message",
      color: "teal",
      position: 1,
      permissions: ["approve_actions", "invite_people"],
    },
    {
      ...custom,
      id: FINANCE,
      name: "Finance",
      icon: "wallet",
      color: "amber",
      position: 2,
      permissions: ["view_usage"],
    },
    { ...everyone, position: 3 },
  ];
  const person = (userId: string, name: string, roleIds: string[]) => ({
    userId,
    name,
    email: `${name.toLowerCase()}@example.com`,
    image: null,
    role: "member" as const,
    roleIds,
    joinedAt: "2026-10-01T12:00:00.000Z",
    handle: name.toLowerCase(),
    timezone: "America/Sao_Paulo",
  });
  state.members.push(
    person("u-carla", "Carla", [SUPPORT]),
    person("u-diego", "Diego", [SUPPORT]),
    person("u-nina", "Nina", [FINANCE]),
  );
  const channel = (id: string, name: string, more: Partial<Channel>): Channel => ({
    id,
    name,
    topic: "",
    visibility: "private",
    isMember: true,
    createdAt: "2026-10-01T12:00:00.000Z",
    ...more,
  });
  state.channels.push(
    channel("chan-support", "support", { audienceRoleIds: [SUPPORT] }),
    channel("chan-board", "board", {}),
  );
  state.channelMembers["chan-support"] = [
    { type: "person", id: "u-walter" },
    { type: "person", id: "u-carla" },
    { type: "person", id: "u-diego" },
  ];
  state.channelMembers["chan-board"] = [{ type: "person", id: "u-walter" }];
  const atlas = state.agents.find((a) => a.id === ATLAS_ID) as Agent;
  atlas.audience = { mode: "owner", userIds: [], roleIds: [] };
  return state;
}

const role = (id: string, play?: StoryObj["play"], tab?: string) =>
  settingsScreen(`/org/${ORG_ID}/settings/roles/${id}${tab ? `?tab=${tab}` : ""}`, { state: withRoles, play });

const page = () => within(document.body);

/** The switch on the permission row titled `title`. */
async function permSwitch(title: string) {
  const heading = await page().findByText(title, { selector: ".ac-setrow__title" }, { timeout: 5000 });
  const row = heading.closest(".roles-perm") as HTMLElement;
  return within(row).getByRole("switch");
}

/** Support's permissions: what it adds to everyone's, each row with who else has it. */
export const Permissions: StoryObj = { ...role(SUPPORT), tags: ["long-text"] };

/** Support's channels: #general fixed, #support its own, #board closed to it. */
export const Channels: StoryObj = role(SUPPORT, undefined, "channels");

/** Support's agents: Ada, whom everyone talks to, and Atlas, who answers only João. */
export const Agents: StoryObj = role(SUPPORT, undefined, "agents");

/** The two people who hold Support. */
export const People: StoryObj = role(SUPPORT, undefined, "people");

/** Everyone's base role: what every person in the workspace can. */
export const Everyone: StoryObj = role("everyone");

/** The owners as a role on top: what only they do, and who they are. */
export const Owner: StoryObj = role("owner");

/** A role nobody has any more: someone deleted it. */
export const Gone: StoryObj = role("role-deleted");

/** The role's name opens the other roles, to go to one. */
export const GoToAnotherRole: StoryObj = role(SUPPORT, async () => {
  const name = await page().findByRole("heading", { level: 2, name: /Support/ }, { timeout: 5000 });
  await userEvent.click(within(name).getByRole("button"));
  await expect(await page().findByRole("menu", {}, { timeout: 5000 })).toBeVisible();
});

/** The role's ⋯: invite with it, duplicate, move, delete. */
export const MoreOptions: StoryObj = role(SUPPORT, async () => {
  await openMenu("More options");
});

/** Name, color and icon, with the live preview. */
export const NameColorAndIcon: StoryObj = role(SUPPORT, async () => {
  await press("Change name, color and icon");
  await dialogOpen("Name, color and icon");
});

/** Delete role: who leaves it, before it goes. */
export const DeleteRole: StoryObj = role(SUPPORT, async () => {
  await openMenu("More options");
  await press("Delete role", "menuitem");
  await dialogOpen("Delete Support?");
});

/** Turning off what everyone has asks who may, naming who loses it. */
export const WhoCan: StoryObj = role(SUPPORT, async () => {
  await userEvent.click(await permSwitch("Create channels"));
  await dialogOpen(/^Who can/);
});

/** Administrator asks first: it lets the role's people do everything. */
export const TurnOnAdministrator: StoryObj = role(SUPPORT, async () => {
  await userEvent.click(await onPage(`#role-${SUPPORT}-admin`));
  await dialogOpen("Turn on Administrator in Support?");
});

/** Opening an invite-only channel to the role asks first. */
export const OpenChannel: StoryObj = role(
  SUPPORT,
  async () => {
    await userEvent.click(await page().findByRole("checkbox", { name: /^board/ }, { timeout: 5000 }));
    await dialogOpen("Open #board to Support?");
  },
  "channels",
);

/** Unticking a public channel asks who sees it. */
export const WhoSeesChannel: StoryObj = role(
  SUPPORT,
  async () => {
    await userEvent.click(await page().findByRole("checkbox", { name: /^eng/ }, { timeout: 5000 }));
    await dialogOpen("Who sees #eng");
  },
  "channels",
);

/** Unticking an agent everyone talks to asks who talks to it. */
export const WhoTalksToAgent: StoryObj = role(
  SUPPORT,
  async () => {
    await userEvent.click(await page().findByRole("checkbox", { name: /^Ada/ }, { timeout: 5000 }));
    await dialogOpen("Who can talk to Ada");
  },
  "agents",
);

/** Add people to the role, from those who don't have it yet. */
export const AddPeople: StoryObj = role(
  SUPPORT,
  async () => {
    await press("Add people");
    await dialogOpen("Add to Support");
  },
  "people",
);

/** A person's ⋯ in the role: taking it from them, the way out every list has. */
export const PersonMenu: StoryObj = role(
  SUPPORT,
  async () => {
    await openMenuInView("More for Carla");
  },
  "people",
);

/** Taking the role from someone asks once, saying what they lose. */
export const RemovePerson: StoryObj = role(
  SUPPORT,
  async () => {
    await openMenuInView("More for Carla");
    await press("Remove", "menuitem");
    await dialogOpen("Remove Carla from Support?");
  },
  "people",
);

/** Walter takes himself out of Support: it asks first, since only someone above gives it back. */
export const RemoveYourself: StoryObj = settingsScreen(`/org/${ORG_ID}/settings/roles/${SUPPORT}?tab=people`, {
  state: (s) => {
    withRoles(s);
    const me = s.members.find((m) => m.userId === "u-walter");
    if (me) me.roleIds = [SUPPORT];
    return s;
  },
  play: async () => {
    await openMenuInView("More for Walter");
    await press("Remove", "menuitem");
    await dialogOpen("Remove yourself from Support?");
  },
});
