import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { ADA_ID, type FakeState, withRightHand } from "../../test/fake-api";
import { ATLAS_ID, ORG_ID, screen } from "../app";
import { stillFor } from "../chat/still";
import { dialogOpen, onPage, press } from "../plays";

const meta = {
  title: "Web/Agents/Team",
  parameters: {
    covers: {
      route: "/org/$orgId/team",
      files: [
        "pages/TeamPage.tsx",
        "components/team/TeamList.tsx",
        "components/team/TeamChart.tsx",
        "components/team/TeamMap.tsx",
        "components/team/TeamSectors.tsx",
        "components/team/TeamUsage.tsx",
        "components/team/AgentsBulk.tsx",
        "components/team/ReportsTo.tsx",
        "components/ai/AiChoiceDialog.tsx",
        "components/ai/UseOnAgents.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const TEAM = `/org/${ORG_ID}/team`;
const SECTOR_ID = "00000000-0000-4000-8000-0000000000e1";
const body = () => within(document.body);

const NAMES = ["Bea", "Caio", "Dara", "Eli", "Fabi", "Gus", "Hana", "Ivo", "Jade", "Kai", "Lia", "Milo"];

/** Extra agents so the list, chart and map have something to lay out. */
const withManyAgents = (state: FakeState, count = NAMES.length) => {
  NAMES.slice(0, count).forEach((name, i) => {
    state.agents.push({
      id: `00000000-0000-4000-8000-00000000b${String(i).padStart(3, "0")}`,
      name,
      handle: name.toLowerCase(),
      role: ["Support", "Sales", "Research", "Finance"][i % 4] as string,
      instructions: `${name} helps the team.`,
      model: "claude-sonnet-5-5",
      ownerUserId: i % 3 === 0 ? "u-walter" : "u-joao",
      hasCredential: true,
      monthlyBudgetUsd: 20 + i,
      createdAt: "2026-10-01T10:00:00.000Z",
    });
  });
  return state;
};

const withSectors = (state: FakeState) => {
  state.agentGroups = [
    { id: SECTOR_ID, name: "Integrations", agentIds: [ATLAS_ID] },
    { id: "00000000-0000-4000-8000-0000000000e2", name: "Engineering", agentIds: [ADA_ID] },
  ];
  return state;
};

const asMember = (state: FakeState) => {
  const org = state.me?.organizations[0];
  if (org) org.role = "member";
  return state;
};

/** The view is kept in the browser; each story picks it with the header's tabs. */
const pickView = async (name: string) => {
  const tabs = await body().findByRole("tablist", { name: "Team view" }, { timeout: 5000 });
  await userEvent.click(within(tabs).getByRole("tab", { name }));
  await expect(within(tabs).getByRole("tab", { name, selected: true })).toBeVisible();
};
const view = (name: string, state?: (s: FakeState) => FakeState) => screen(TEAM, { state, play: () => pickView(name) });

export const List: StoryObj = screen(TEAM, { state: (s) => withSectors(s) });
/** The people, from the switch at the toolbar's start. */
export const People: StoryObj = screen(TEAM, {
  state: (s) => withSectors(s),
  play: async () => {
    await userEvent.click(await body().findByRole("radio", { name: /^People/ }, { timeout: 5000 }));
    // The one heading a phone keeps.
    await body().findByText("Person", { selector: "th" }, { timeout: 5000 });
  },
});
export const OrgChart: StoryObj = view("Org chart", withSectors);
export const ChannelMap: StoryObj = view("Map", withSectors);
export const Departments: StoryObj = view("Departments", withSectors);
/** Everything a department can have: its lead and substitute, its agents, channels and routines. */
export const DepartmentsFilled: StoryObj = view("Departments", (s) => {
  const state = withSectors(s);
  state.agentGroups = state.agentGroups?.map((g) => ({ ...g, leadUserId: "u-walter", backupUserId: "u-joao" }));
  return state;
});
/** Set a lead, pressed: its row comes, to pick who. */
export const DepartmentsSetLead: StoryObj = screen(TEAM, {
  state: (s) => withSectors(s),
  play: async () => {
    await pickView("Departments");
    const [set] = await body().findAllByRole("button", { name: "Set a lead" }, { timeout: 5000 });
    await userEvent.click(set as HTMLElement);
    await body().findByRole("combobox", { name: "Lead of Integrations" }, { timeout: 5000 });
  },
});
export const DepartmentsNone: StoryObj = view("Departments");
export const GovernanceAndUsage: StoryObj = view("Governance and usage");

/** Importing agents, over the page. */
export const ImportAgents: StoryObj = screen(TEAM, {
  state: (s) => withSectors(s),
  play: async () => {
    const head = within(await onPage(".ac-pagehead"));
    await userEvent.click(await head.findByRole("button", { name: "More options" }, { timeout: 5000 }));
    await press("Bring agents from another app", "menuitem");
    await dialogOpen("Bring agents from another app");
  },
});

export const ManyAgents: StoryObj = screen(TEAM, { state: (s) => withSectors(withManyAgents(s)) });
export const ManyAgentsOrgChart: StoryObj = view("Org chart", (s) => withSectors(withManyAgents(s)));
export const ManyAgentsMap: StoryObj = view("Map", (s) => withSectors(withManyAgents(s)));
export const ManyAgentsDepartments: StoryObj = view("Departments", (s) => withSectors(withManyAgents(s)));

/** Nobody on the team yet: one way in, in the middle of the page. */
export const Empty: StoryObj = screen(TEAM, {
  state: (s) => {
    s.agents = [];
    return s;
  },
});

/** The workspace's right hand is not a row of the list; its other agents are. */
export const WithRightHand: StoryObj = screen(TEAM, { state: (s) => withRightHand(s) });

/** A plain member reads the team; nothing to create or change. */
export const AsMember: StoryObj = screen(TEAM, { state: (s) => asMember(withSectors(s)) });
export const AsMemberEmpty: StoryObj = screen(TEAM, {
  state: (s) => {
    s.agents = [];
    return asMember(s);
  },
});

const withArchived = (s: FakeState) => {
  s.former = [
    { id: "agent-old-1", name: "Nico", role: "Support", appearance: null, deleted: false, canManage: true },
    { id: "agent-old-2", name: "Opal", role: "Sales", appearance: null, deleted: false, canManage: true },
  ];
  return s;
};

/** Agents archived: closed at the list's foot, with how many. */
export const ArchivedAgents: StoryObj = screen(TEAM, { state: withArchived });

/** The archived ones open: each with its ⋯ to restore or delete it. */
export const ArchivedAgentsOpen: StoryObj = screen(TEAM, {
  state: withArchived,
  play: async () => {
    await userEvent.click(await body().findByRole("heading", { name: "Archived" }, { timeout: 5000 }));
    await expect(await body().findByRole("button", { name: "Nico options" }, { timeout: 5000 })).toBeVisible();
  },
});

/** Archived agents picked: the same bar as the table's, with Restore. */
export const ArchivedAgentsPicked: StoryObj = screen(TEAM, {
  state: withArchived,
  play: async () => {
    await userEvent.click(await body().findByRole("heading", { name: "Archived" }, { timeout: 5000 }));
    for (const name of ["Select Nico", "Select Opal"])
      await userEvent.click(await body().findByRole("checkbox", { name }, { timeout: 5000 }));
    await expect(await body().findByRole("button", { name: "Restore" }, { timeout: 5000 })).toBeVisible();
  },
});

export const LongNames: StoryObj = {
  ...screen(TEAM, {
    state: (s) => {
      const ada = s.agents.find((a) => a.id === ADA_ID);
      if (ada) {
        ada.name = "Adalberto-Maximiliano-Konstantinopolitano";
        ada.role = "Senior release engineer for the payments and checkout platform and its mobile clients";
      }
      s.agentGroups = [{ id: SECTOR_ID, name: "Platform reliability and developer experience", agentIds: [ADA_ID] }];
      return s;
    },
  }),
  tags: ["long-text"],
};

/** The row's own options menu, opened as a person does: on a phone the table slides until its ⋯ shows. */
export const RowMenu: StoryObj = screen(TEAM, {
  state: (s) => withSectors(s),
  play: async () => {
    const [options] = await body().findAllByRole("button", { name: "Ada options" }, { timeout: 5000 });
    // Slide only the table's own scroller (scrollIntoView would also move the page, which the picture puts back) to
    // its end, held there until its width stops changing; then picture the menu once it stops moving.
    const scroller = (options as HTMLElement).closest("table")?.parentElement;
    if (scroller)
      await stillFor(() => {
        scroller.scrollLeft = scroller.scrollWidth;
        return `${scroller.scrollLeft}:${scroller.scrollWidth}`;
      });
    await userEvent.click(options as HTMLElement);
    const menu = await body().findByRole("menu", {}, { timeout: 5000 });
    await stillFor(() => {
      const r = menu.getBoundingClientRect();
      return `${r.x}:${r.y}:${r.width}:${r.height}:${scroller?.scrollLeft}`;
    });
  },
});

/** Selecting agents brings up the bulk bar. */
export const BulkSelection: StoryObj = screen(TEAM, {
  state: (s) => withSectors(s),
  play: async () => {
    const [pick] = await body().findAllByRole("checkbox", { name: "Select Ada" }, { timeout: 5000 });
    await userEvent.click(pick as HTMLElement);
    await body().findByRole("button", { name: "Clear selection" }, { timeout: 5000 });
  },
});

/** "Change AI" for the selected agents. */
export const BulkChangeAi: StoryObj = screen(TEAM, {
  state: (s) => withSectors(s),
  play: async () => {
    const [pick] = await body().findAllByRole("checkbox", { name: "Select Ada" }, { timeout: 5000 });
    await userEvent.click(pick as HTMLElement);
    await userEvent.click(await body().findByRole("button", { name: "Change AI" }, { timeout: 5000 }));
    await body().findByRole("dialog", {}, { timeout: 5000 });
  },
});

/** "Change AI" for two agents: one AI for both, each with what it would take. */
export const BulkChangeAiForTwo: StoryObj = screen(TEAM, {
  state: (s) => withSectors(s),
  play: async () => {
    for (const name of ["Select Ada", "Select Atlas"]) {
      const [pick] = await body().findAllByRole("checkbox", { name }, { timeout: 5000 });
      await userEvent.click(pick as HTMLElement);
    }
    await userEvent.click(await body().findByRole("button", { name: "Change AI" }, { timeout: 5000 }));
    await body().findByRole("dialog", { name: "Change AI for 2 agents" }, { timeout: 5000 });
  },
});

export const BulkChangeOwner: StoryObj = screen(TEAM, {
  state: (s) => withSectors(s),
  play: async () => {
    const [pick] = await body().findAllByRole("checkbox", { name: "Select Ada" }, { timeout: 5000 });
    await userEvent.click(pick as HTMLElement);
    await userEvent.click(await body().findByRole("button", { name: "Change owner" }, { timeout: 5000 }));
    await body().findByRole("dialog", {}, { timeout: 5000 });
  },
});

export const BulkChangeDepartment: StoryObj = screen(TEAM, {
  state: (s) => withSectors(s),
  play: async () => {
    const [pick] = await body().findAllByRole("checkbox", { name: "Select Ada" }, { timeout: 5000 });
    await userEvent.click(pick as HTMLElement);
    await userEvent.click(await body().findByRole("button", { name: "Change department" }, { timeout: 5000 }));
    await body().findByRole("dialog", {}, { timeout: 5000 });
  },
});
