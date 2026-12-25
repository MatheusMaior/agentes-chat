import type { Meta, StoryObj } from "@storybook/react-vite";
import { meWithRole } from "../../test/fake-api";
import { ORG_ID, screen } from "../app";
import { dialogOpen, openMenu, press } from "../plays";

const meta = {
  title: "Web/Work/Task page",
  parameters: {
    covers: { route: "/org/$orgId/issues/$number" },
  },
} satisfies Meta;
export default meta;

const task = (n: number) => `/org/${ORG_ID}/issues/${n}`;

/** To do, with a description, criteria, a due date and a person on it. */
export const Planned: StoryObj = screen(task(131));

/** Add: the fields a task has that nobody filled yet. */
export const AddField: StoryObj = screen(task(131), {
  play: async () => {
    await openMenu("Add");
  },
});

/** An agent is working on it now: the work box shows its steps. */
export const AgentWorking: StoryObj = screen(task(129));

/** In review, with a pull request attached. */
export const InReview: StoryObj = screen(task(128));

export const Done: StoryObj = screen(task(126));

export const NotFound: StoryObj = screen(task(9999));

/** A member whose roles give no extra rights: no way to delete the task. */
export const MemberWithoutExtraRights: StoryObj = screen(task(131), {
  state: (s) => {
    meWithRole(s, []);
    return s;
  },
});

const dialogs = {
  layout: "fullscreen",
  covers: { route: "/org/$orgId/issues/$number", files: ["pages/IssueDelete.tsx", "pages/IssueAssignees.tsx"] },
};

/** Delete task, from the page's ⋯: what goes with it. */
export const DeleteAsks: StoryObj = {
  ...screen(task(129), {
    play: async () => {
      await openMenu("More options");
      await press("Delete task", "menuitem");
      await dialogOpen(/^Delete task #129/);
    },
  }),
  parameters: dialogs,
};

/** Assignee: the people and agents of the workspace, the ones on it ticked on top. */
export const Assignees: StoryObj = {
  ...screen(task(131), {
    play: async () => {
      await press(/^Assignee/);
      await dialogOpen("Assignee");
    },
  }),
  parameters: dialogs,
};
