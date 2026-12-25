import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { ADA_ID, ORG_ID, screen } from "../app";
import { dialogOpen, openMenu, press } from "../plays";

const meta = {
  title: "Web/Agents/Memory",
  parameters: {
    covers: { route: "/org/$orgId/agents/$agentId/memory", files: ["pages/MemoryPage.tsx"] },
  },
} satisfies Meta;
export default meta;

const memory = (query = "", id = ADA_ID) => `/org/${ORG_ID}/agents/${id}/memory${query}`;
const page = () => within(document.body);

/** What Ada knows: facts and decisions, one pinned, one from outside and not trusted. */
export const Known: StoryObj = screen(memory());

/** Lessons and preferences, learned from corrections. */
export const Lessons: StoryObj = screen(memory(), {
  play: async () => {
    await press(/^Lessons and preferences/, "tab");
    await page().findByText(/João prefers small pull requests/, {}, { timeout: 5000 });
  },
});

/** What she no longer uses: archived, with how long it went unused. */
export const Archived: StoryObj = screen(memory(), {
  play: async () => {
    await press(/^Archived/, "tab");
    await page().findByText(/Staging lives at/, {}, { timeout: 5000 });
  },
});

/** Opened at one memory by a link (`?item=`): its tab, the page landed on it. */
export const OpenedAtOne: StoryObj = screen(memory("?item=mem-4"));

/** A memory's ⋯: edit, pin, archive. */
export const ActionsMenu: StoryObj = screen(memory(), {
  play: async () => {
    await openMenu("Actions for this decision");
  },
});

/** Two picked: the bar at the foot archives them together. */
export const Picked: StoryObj = screen(memory(), {
  play: async () => {
    const boxes = await page().findAllByRole("checkbox", { name: /^Select / }, { timeout: 5000 });
    for (const box of boxes.slice(0, 2)) await userEvent.click(box);
    await expect(await page().findByRole("toolbar", { name: "Selection" })).toBeVisible();
  },
});

/** Edit, from the ⋯: the text and where it came from. */
export const Edit: StoryObj = screen(memory(), {
  play: async () => {
    await openMenu("Actions for this decision");
    await press("Edit", "menuitem");
    await dialogOpen("Edit decision");
  },
});

/** A search that finds nothing. */
export const NoMatch: StoryObj = screen(memory(), {
  play: async () => {
    await userEvent.type(
      await page().findByPlaceholderText("Search what Ada knows", {}, { timeout: 5000 }),
      "zzzz-nothing",
    );
    await expect(await page().findByText(/Nothing found for/, {}, { timeout: 5000 })).toBeVisible();
  },
});

/** An agent that has learned nothing yet: its face and a way to teach it. */
export const Empty: StoryObj = screen(memory(), { state: { memories: [] } });

/** A link to an agent that is gone. */
export const AgentNotFound: StoryObj = screen(memory("", "agent-gone"));

/** A memory too long for one line, with an address that does not break. */
export const LongMemory: StoryObj = {
  ...screen(memory(), {
    state: (s) => {
      const [first] = s.memories;
      if (first)
        s.memories.unshift({
          ...first,
          id: "mem-long",
          kind: "fact",
          pinned: false,
          text: `Every release of the checkout service is announced in the release channel with its changelog, the migration notes, the rollback plan and the dashboards to watch for the first hour, at https://example.com/${"releases/checkout/".repeat(6)}notes.`,
          source: "From a conversation in #eng · Oct 9",
        });
      return s;
    },
  }),
  tags: ["long-text"],
};
