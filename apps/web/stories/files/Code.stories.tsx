import type { CodeSession } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { STACKED } from "../../src/components/code/layout";
import { ADA_ID, ATLAS_ID, ENG_ID, NOW, ORG_ID } from "../../test/fake-api";
import { dialogOpen, onPage, press } from "../plays";
import { filesScreen, inEng } from "./page";

const meta = {
  title: "Web/Files/Code",
  parameters: {
    covers: {
      route: "/org/$orgId/code/",
      files: [
        "components/code/CodePage.tsx",
        "components/code/CodeHome.tsx",
        "components/code/CodeList.tsx",
        "components/code/CodePanel.tsx",
        "components/code/CodeFiles.tsx",
        "components/code/CodeGit.tsx",
        "components/code/CodeSessionView.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const code = `/org/${ORG_ID}/code`;
const at = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

const session = (id: string, over: Partial<CodeSession>): CodeSession => ({
  id,
  channelId: ENG_ID,
  rootId: "root-1",
  title: "Fix the cart total when a coupon is removed",
  repo: "acme/shop",
  branch: `agent/${id}`,
  baseBranch: "main",
  baseFrom: null,
  agentId: ADA_ID,
  machineId: null,
  worktree: { state: "ready", error: null, errorCode: null },
  local: false,
  pr: null,
  stat: { files: 3, added: 42, removed: 7, at: at(5) },
  plan: null,
  work: "idle",
  createdBy: "u-walter",
  createdAt: at(120),
  lastAt: at(5),
  ...over,
});

const SESSIONS: CodeSession[] = [
  session("s-working", {
    title: "Fix the cart total when a coupon is removed",
    work: "working",
    plan: {
      at: at(2),
      items: [
        { title: "Reproduce the bug in a test", status: "done" },
        { title: "Recalculate the total on removal", status: "doing" },
        { title: "Update the checkout snapshot", status: "todo" },
      ],
    },
  }),
  session("s-waiting", { title: "Add a retry to the webhook sender", work: "waiting", agentId: ATLAS_ID }),
  session("s-pr", { title: "Rename the orders table columns", pr: { number: 218, url: "https://example.com/pr/218" } }),
  session("s-preparing", {
    title: "Upgrade the build tool",
    work: "preparing",
    worktree: { state: "preparing", error: null, errorCode: null },
  }),
  session("s-failed", {
    title: "Migrate the invoice job",
    work: "failed",
    worktree: { state: "failed", error: "The repository could not be cloned.", errorCode: "github_access" },
  }),
  session("s-long", {
    title:
      "Investigate why the nightly export of every customer's historical invoices sometimes stops halfway through and never resumes",
    repo: "acme/a-repository-with-a-name-that-is-much-longer-than-the-sidebar-can-possibly-show",
  }),
];

/** Starts the Code page with agents that can code and the sessions above. */
const withSessions = (path: string, sessions: CodeSession[], play?: StoryObj["play"], canStart = true) =>
  filesScreen(path, {
    play,
    state: (s) => {
      s.codeWork = true;
      s.messages.push(
        inEng(
          "root-1",
          { type: "person", id: "u-walter" },
          "@ada the cart total is wrong after a coupon is removed",
          at(120),
        ),
        {
          ...inEng("reply-1", { type: "agent", id: ADA_ID }, "On it: I reproduced it in a test first.", at(118)),
          threadId: "root-1",
        },
      );
      return s;
    },
    prepare: (api) => {
      api.code.list = async () => sessions;
      api.code.start = async () => ({
        agents: canStart
          ? [
              { agentId: ADA_ID, repos: ["acme/shop", "acme/docs"], any: false },
              { agentId: ATLAS_ID, repos: ["acme/shop"], any: false },
            ]
          : [],
      });
      api.code.get = async (_orgId, id) => {
        const found = sessions.find((s) => s.id === id);
        if (!found) throw new Error("session not found");
        return found;
      };
    },
  });

/** The original composer and the link to continue in the selected agent's chat. */
export const Home: StoryObj = withSessions(code, SESSIONS);

/** No session yet. */
export const HomeEmpty: StoryObj = withSessions(code, []);

/** The only coding agent left, but the person's existing session is still accessible. */
export const HomeWithoutAgent: StoryObj = withSessions(code, SESSIONS.slice(0, 1), undefined, false);

export const RepoPicker: StoryObj = withSessions(code, SESSIONS, async () => {
  await press(/^Where to work/);
  await dialogOpen("Where to work");
});

/** A session that is running, with its plan on top. */
export const SessionWorking: StoryObj = {
  ...withSessions(`${code}/s-working`, SESSIONS),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/code/$sessionId" } },
};

/** The overview where the window has no room for it beside the conversation: a tab of the session's. */
export const SessionOverviewTab: StoryObj = {
  ...withSessions(`${code}/s-working`, SESSIONS, async () => {
    const tabs = await onPage(".code-tabs");
    if (matchMedia(STACKED).matches) await userEvent.click(await within(tabs).findByRole("tab", { name: "Overview" }));
  }),
  tags: ["mid-width"],
};

/** A session waiting on the person, with a pull request open. */
export const SessionWithPullRequest: StoryObj = withSessions(`${code}/s-pr`, SESSIONS);

/** A session whose worktree is still being prepared. */
export const SessionPreparing: StoryObj = withSessions(`${code}/s-preparing`, SESSIONS);

/** A session whose worktree failed. */
export const SessionFailed: StoryObj = withSessions(`${code}/s-failed`, SESSIONS);

/** A session with a title and a repository name that do not fit. */
export const SessionLongNames: StoryObj = {
  ...withSessions(`${code}/s-long`, SESSIONS),
  tags: ["long-text"],
};

/** A session's ⋯: its pull request and Close session. */
export const SessionMenu: StoryObj = withSessions(`${code}/s-pr`, SESSIONS, async () => {
  const head = await onPage(".code-head");
  await userEvent.click(await within(head).findByRole("button", { name: "More" }, { timeout: 5000 }));
  await within(document.body).findByRole("menu", {}, { timeout: 5000 });
});
