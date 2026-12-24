import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import type { FakeState } from "../../test/fake-api";
import { ADA_ID, ATLAS_ID, ORG_ID, screen } from "../app";
import { dialogOpen } from "../plays";

const meta = {
  title: "Web/Agents/Agent overlays",
  parameters: {
    covers: {
      route: "/org/$orgId/agents/$agentId/",
      files: [
        "components/AgentFields.tsx",
        "components/DeleteAgentDialog.tsx",
        "components/AgentSetup.tsx",
        "components/AgentGroups.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const page = () => within(document.body);
const agentPage = (query: string) => `/org/${ORG_ID}/agents/${ADA_ID}${query}`;

/** The last button with this name: the sidebar before the page may have one named alike. */
const pressLast = async (name: string | RegExp) => {
  const buttons = await page().findAllByRole("button", { name }, { timeout: 5000 });
  await userEvent.click(buttons.at(-1) as HTMLElement);
};

/** Settings › Look: the ninth swatch, Custom, opens a colour picker. */
export const CustomColor: StoryObj = screen(agentPage("?tab=settings"), {
  play: async () => {
    await pressLast("Custom");
    await dialogOpen("Custom");
  },
});

/** Settings › Danger zone › Delete: what goes and what stays, then the agent's name typed. */
export const DeleteAgent: StoryObj = screen(agentPage("?tab=settings&sec=danger"), {
  play: async () => {
    await pressLast("Delete");
    await dialogOpen();
  },
});

/** An agent's setup checklist in its DM: a step's Choose opens that step's dialog. */
export const SetupStep: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
  state: (s: FakeState) => {
    const ada = s.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.setup = { role: "dev", done: [] };
    return s;
  },
  play: async () => {
    const [choose] = await page().findAllByRole("button", { name: "Choose" }, { timeout: 5000 });
    await userEvent.click(choose as HTMLElement);
    await dialogOpen();
  },
});

const SECTOR_ID = "00000000-0000-4000-8000-0000000000e1";
const withSectors = (s: FakeState) => {
  s.agentGroups = [
    { id: SECTOR_ID, name: "Integrations", agentIds: [ATLAS_ID] },
    { id: "00000000-0000-4000-8000-0000000000e2", name: "Engineering", agentIds: [ADA_ID] },
  ];
  return s;
};

/** Team › Departments, the view picked with the header's tabs. */
const departments = async () => {
  const tabs = await page().findByRole("tablist", { name: "Team view" }, { timeout: 5000 });
  await userEvent.click(within(tabs).getByRole("tab", { name: "Departments" }));
};

const team = (play: () => Promise<unknown>): StoryObj =>
  screen(`/org/${ORG_ID}/team`, {
    state: withSectors,
    play: async () => {
      await departments();
      await play();
    },
  });

const groupMenu = async () => {
  await pressLast("Integrations options");
  return page().findByRole("menu", {}, { timeout: 5000 });
};

/** A department's ⋯: edit, move up or down, delete. */
export const DepartmentMenu: StoryObj = team(groupMenu);

/** New department: its name and its agents. */
export const NewDepartment: StoryObj = team(async () => {
  await pressLast("New department");
  await dialogOpen("New department");
});

/** Editing a department, from its ⋯. */
export const EditDepartment: StoryObj = team(async () => {
  await userEvent.click(within(await groupMenu()).getByRole("menuitem", { name: "Edit" }));
  await dialogOpen("Edit department");
});

/** Deleting a department, from its ⋯: its agents stay. */
export const DeleteDepartment: StoryObj = team(async () => {
  await userEvent.click(within(await groupMenu()).getByRole("menuitem", { name: "Delete department" }));
  await dialogOpen("Delete the department Integrations?");
});
