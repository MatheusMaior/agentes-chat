import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { ADA_ID, ORG_ID } from "../../test/fake-api";
import { dialogOpen, onPage } from "../plays";
import { filesScreen as screen } from "./page";

const meta = {
  title: "Web/Files/Wiki dialogs",
  parameters: {
    covers: {
      route: "/org/$orgId/wiki/$slug",
      files: ["components/WikiLinks.tsx", "components/WhoSees.tsx", "components/wiki/WikiAudience.tsx"],
    },
  },
} satisfies Meta;
export default meta;

const wiki = `/org/${ORG_ID}/wiki`;
const page = () => within(document.body);

/** A link to another page, focused: that page's first lines. */
export const LinkPreview: StoryObj = screen(`${wiki}/overview`, {
  play: async () => {
    const links = await page().findAllByRole("link", { name: "Onboarding" }, { timeout: 5000 });
    const link = links.find((a) => a.classList.contains("wiki-link")) ?? (links[0] as HTMLElement);
    // Reached by the keys, as a person tabbing to it: a hover card closes once the pointer leaves for the picture.
    await userEvent.keyboard("{Tab>}");
    link.focus();
    await userEvent.keyboard("{/Tab}");
    await page().findByRole("dialog", { name: "Preview of Onboarding" }, { timeout: 5000 });
    await page().findByText(/The first week's steps/, {}, { timeout: 5000 });
  },
});

/** Who sees a new page: everyone, only me, or some people. */
export const WhoSeesNewPage: StoryObj = screen(`${wiki}?new=Release%20checklist`, {
  play: async () => {
    await page().findByDisplayValue("Release checklist", {}, { timeout: 5000 });
    const [who] = await page().findAllByRole("button", { name: /^Who sees it/ }, { timeout: 5000 });
    await userEvent.click(who as HTMLElement);
    await dialogOpen();
  },
});

/** A folder's access with all agents lowered to View: the agent that wrote most of its pages stays with Edit. */
export const FolderAccess: StoryObj = screen(`${wiki}/overview`, {
  prepare: (api) => {
    api.wiki.folderAudience = async () => ({ own: null, above: null, writerAgentId: ADA_ID });
  },
  play: async () => {
    // On a narrow screen the page list, with its folders, is in a drawer that keeps its buttons on the page.
    (await onPage('[aria-label="Access to the folder Processes"]')).click();
    await dialogOpen("Access to the folder Processes");
    const all = await page().findByRole("combobox", { name: "What All agents can do" }, { timeout: 5000 });
    all.focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.click(await page().findByRole("option", { name: /^View/ }, { timeout: 5000 }));
    await page().findByText("Wrote most of these pages", {}, { timeout: 5000 });
  },
});
