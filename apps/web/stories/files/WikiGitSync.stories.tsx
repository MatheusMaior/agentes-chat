import type { WikiGitConflictDetail, WikiGitSync } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { ORG_ID } from "../../test/fake-api";
import { storyI18n } from "../app";
import { filesScreen as screen } from "./page";

const meta = {
  title: "Web/Files/Wiki Git sync",
  parameters: {
    covers: {
      route: "/org/$orgId/wiki",
      files: ["pages/WikiPage.tsx", "components/wiki/WikiGitSync.tsx"],
    },
  },
} satisfies Meta;
export default meta;

const conflict: WikiGitConflictDetail = {
  id: "ab5722b3-d5b3-4a46-89ca-2730dc8ce262",
  path: "processes/onboarding.md",
  pageId: "23901805-0244-451a-b350-28638ceab3db",
  kind: "content",
  at: "2026-12-18T10:15:00.000Z",
  revision: "4".repeat(64),
  baseBody: "# Onboarding\n\nRequest access before your first deployment.",
  wikiBody:
    "# Onboarding\n\nRequest access in the team channel.\n\n## First deployment\n\nFollow the release checklist.",
  gitBody: "# Onboarding\n\nAsk your manager for access.\n\n## First deployment\n\nFollow the release checklist.",
};
const active: WikiGitSync = {
  id: "f1320e55-d166-4d1e-ae01-7e0ea0bf0862",
  connectionId: "conn-gh",
  host: "github",
  repoPath: "acme/handbook",
  branch: "main",
  directory: "docs/wiki",
  enabled: true,
  intervalMinutes: 5,
  lastSyncedAt: "2026-12-18T10:15:00.000Z",
  lastCommit: "c20df235a01f34645",
  lastError: null,
  running: false,
  pendingCount: 0,
  pending: [],
  conflicts: [],
};

function flow(
  sync: WikiGitSync | null,
  step?: "app" | "repositories" | "review" | "menu" | "disconnect" | "merge",
): StoryObj {
  return screen(`/org/${ORG_ID}/wiki`, {
    state: (state) => {
      state.gitSync = sync;
      state.gitConflict = conflict;
      const github = state.connections.find((c) => c.connector === "github");
      if (step === "app" && github) github.authType = "github_app";
      state.githubRepos = {
        connected: true,
        truncated: false,
        accounts: [
          {
            host: "github",
            hostLabel: "GitHub",
            prefix: "acme",
            login: "acme",
            type: "Organization",
            repositories: ["handbook", "design-system", "engineering", "product-notes"].map((name) => ({
              name,
              owner: "acme",
              fullName: `acme/${name}`,
              private: true,
              updatedAt: "2026-12-18T10:15:00.000Z",
            })),
          },
        ],
        elsewhere: [],
      };
      return state;
    },
    play: async (context) => {
      const { t } = storyI18n(context);
      const body = within(document.body);
      const wait = { timeout: 8000 };
      const heading = await body.findByRole("heading", { name: t("wiki.homeTitle", { org: "Acme" }) }, wait);
      const header = within(heading.closest(".ac-pagehead") as HTMLElement);
      await userEvent.click(header.getByRole("button", { name: t("common.more") }));
      await userEvent.click(await body.findByRole("menuitem", { name: t("wiki.gitSync.open") }, wait));
      const dialog = within(
        await body.findByRole("dialog", { name: t(sync ? "wiki.gitSync.open" : "wiki.gitSync.title") }, wait),
      );
      if (!sync) {
        const repos = await dialog.findByRole("combobox", { name: t("wiki.gitSync.repository") }, wait);
        if (step === "repositories") {
          await userEvent.click(repos);
          await body.findByRole("option", { name: "acme/handbook" }, wait);
        }
        if (step === "app") await dialog.findByRole("button", { name: t("githubApp.connectAccount") }, wait);
        return;
      }
      await dialog.findByRole("button", { name: t("wiki.gitSync.syncNow") }, wait);
      if (step === "menu" || step === "disconnect") {
        await userEvent.click(await dialog.findByRole("button", { name: t("common.more") }, wait));
        const disconnect = await body.findByRole("menuitem", { name: t("wiki.gitSync.disconnect") }, wait);
        if (step === "disconnect") {
          await userEvent.click(disconnect);
          await body.findByRole("button", { name: t("wiki.gitSync.disconnect") }, wait);
        }
      }
      if (step === "review" || step === "merge") {
        await userEvent.click(await dialog.findByRole("button", { name: conflict.path }, wait));
        const resolution = await body.findByRole("combobox", { name: t("wiki.gitSync.resolution") }, wait);
        if (step === "merge") {
          await userEvent.click(resolution);
          await userEvent.click(await body.findByRole("option", { name: t("wiki.gitSync.merge") }, wait));
          await body.findByRole("textbox", { name: t("wiki.gitSync.finalVersion") }, wait);
        }
      }
    },
  });
}
export const Setup = flow(null);
export const Repositories = flow(null, "repositories");
/** GitHub through the app alone: why others are missing, and the way to an account that has them. */
export const ThroughTheApp = flow(null, "app");
export const ActiveSync = flow(active);
export const Actions = flow(active, "menu");
export const Paused = flow({ ...active, enabled: false });
export const Pending = flow({
  ...active,
  pendingCount: 2,
  pending: [
    { id: "one", folder: "Processes", title: "Deploy" },
    { id: "two", folder: "", title: "Overview" },
  ],
});
export const FailedPush: StoryObj = {
  ...flow({ ...active, lastError: "wiki.git_push_failed" }),
  tags: ["narrow", "long-text"],
};
export const NeedsReview = flow({ ...active, conflicts: [conflict] });
export const ConflictReview = flow({ ...active, conflicts: [conflict] }, "review");
export const ManualMerge = flow({ ...active, conflicts: [conflict] }, "merge");
export const Disconnect = flow(active, "disconnect");
