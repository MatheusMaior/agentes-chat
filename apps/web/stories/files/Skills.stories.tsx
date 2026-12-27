import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { ADA_ID, ORG_ID } from "../../test/fake-api";
import { dialogOpen, openMenu, press } from "../plays";
import { filesScreen as screen } from "./page";

const meta = {
  title: "Web/Files/Skills",
  parameters: {
    covers: {
      route: "/org/$orgId/skills/",
      files: [
        "components/skills/SkillsPage.tsx",
        "components/skills/SkillAgentsDialog.tsx",
        "components/skills/SkillPage.tsx",
        "components/skills/TeachSkillDialog.tsx",
        "components/Skills.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const skills = `/org/${ORG_ID}/skills`;
const page = () => within(document.body);

/** What the team knows: each skill, where it came from and how many agents use it. */
export const List: StoryObj = screen(skills, {});

/** The skills couldn't be read: what happened and Try again, never an empty library. */
export const ListFailed: StoryObj = screen(skills, {
  prepare: (api) => {
    api.skills.list = async () => {
      throw new Error("offline");
    };
  },
});

/** No skill yet. */
export const Empty: StoryObj = screen(skills, {
  prepare: (api) => {
    api.skills.list = async () => [];
  },
});

/** What one agent knows and what it could learn. */
export const ForAgent: StoryObj = screen(`${skills}?for=${ADA_ID}`, {});

/** A search that finds nothing. */
export const NoResults: StoryObj = screen(skills, {
  play: async () => {
    const [search] = await page().findAllByRole("searchbox", { name: "Search skills" }, { timeout: 5000 });
    await userEvent.type(search as HTMLElement, "zzzz-nothing");
    await page().findByText(/Nothing found for/, {}, { timeout: 5000 });
  },
});

/** Teach something new: from a GitHub link, a .zip or written here. */
export const Teach: StoryObj = screen(`${skills}?teach=1`, {
  play: async () => {
    await dialogOpen();
  },
});

/** Install a skill someone already wrote, from its GitHub link. */
export const Install: StoryObj = screen(skills, {
  play: async () => {
    await openMenu(/^More actions$/);
    await press("Bring from a GitHub link", "menuitem");
    await dialogOpen();
  },
});

/** One skill: its text, files, versions, the agents that use it and an update waiting from its link. */
export const Detail: StoryObj = {
  ...screen(skills, {
    play: async () => {
      const [first] = await page().findAllByRole("link", { name: /PR review/ }, { timeout: 5000 });
      await userEvent.click(first as HTMLElement);
      await page().findByText("How to do it", {}, { timeout: 5000 });
    },
  }),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/skills/$skillId" } },
};

/** A password typed into a skill's text: saving asks first. */
export const PasswordInText: StoryObj = screen(skills, {
  play: async () => {
    const [first] = await page().findAllByRole("link", { name: /PR review/ }, { timeout: 5000 });
    await userEvent.click(first as HTMLElement);
    await userEvent.click(await page().findByRole("radio", { name: "Edit" }, { timeout: 5000 }));
    await userEvent.type(await page().findByRole("textbox", { name: "Text" }), " Sign in with password: blue-kite-42");
    await press(/^Save as v/);
    await dialogOpen("This looks like a key or password");
  },
});

/** A skill's ⋯ in the list: "Teach another agent" opens who has it, over the list. */
export const RowTeach: StoryObj = screen(skills, {
  play: async () => {
    await openMenu(/PR review$/);
    await press("Teach another agent", "menuitem");
    await dialogOpen();
  },
});

/** The agents dialog on a skill. */
export const DetailAgents: StoryObj = screen(skills, {
  play: async () => {
    const [first] = await page().findAllByRole("link", { name: /PR review/ }, { timeout: 5000 });
    await userEvent.click(first as HTMLElement);
    await page().findByText("How to do it", {}, { timeout: 5000 });
    await press("Teach another agent");
    await dialogOpen();
  },
});
