import type { SurfaceLink } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { ORG_ID } from "../app";
import { settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/LinkedAccounts",
  parameters: { covers: { route: "/org/$orgId/settings/$section", files: ["components/SurfaceLink.tsx"] } },
} satisfies Meta;
export default meta;

const link = (over: Partial<SurfaceLink> = {}): SurfaceLink => ({
  id: "link-1",
  status: "active",
  display: "15550100",
  profileName: "Ana",
  orgId: ORG_ID,
  orgName: "Acme",
  createdAt: "2026-01-10T11:00:00Z",
  confirmedAt: "2026-01-10T11:01:00Z",
  expiresAt: null,
  nudge: { on: true, afterHours: 4, quietFrom: 22, quietTo: 8 },
  ...over,
});

/** A public surface whose name is a symbol, as an operator may name one: its account with their picture. */
const SOCIAL = { id: "social", name: "\u{1D54F}", reply: "app" as const };
/** A stand-in picture drawn here: the real one is an address on the surface's own image host. */
const AVATAR = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#5b7cfa"/><circle cx="20" cy="16" r="7" fill="#dfe6ff"/><path d="M6 40c2-9 8-13 14-13s12 4 14 13z" fill="#dfe6ff"/></svg>',
)}`;

const dialogShown = async () => {
  await expect(await within(document.body).findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
};

/** The outside chat app's link dialog, opened by the page's search parameter, on a server that bridges one. */
export const LinkDialog: StoryObj = settingsScreen(`/org/${ORG_ID}/settings/links?link=1`, {
  state: { surface: { name: "Example Chat", links: [] } },
  play: dialogShown,
});

/** A linked outside chat app for someone in two workspaces: the one that answers, then its reminder. */
export const LinkedInSeveralWorkspaces: StoryObj = {
  ...settingsScreen(`/org/${ORG_ID}/settings/links`, {
    state: (s) => {
      s.me?.organizations.push({ id: "org-other", name: "Northwind", role: "member" });
      s.surface = { name: "Example Chat", links: [link()] };
      return s;
    },
  }),
  tags: ["long-text"],
};

/** Back from the public surface's sign-in page, waiting on the confirm: the account with its picture. */
export const SocialConfirm: StoryObj = settingsScreen(`/org/${ORG_ID}/settings/links?surface=social&result=pending`, {
  state: {
    surface: {
      ...SOCIAL,
      links: [
        link({
          status: "pending",
          display: "@ana_example",
          profileName: "Ana Example",
          avatarUrl: AVATAR,
          confirmedAt: null,
          expiresAt: "2099-01-01T00:00:00Z",
        }),
      ],
    },
  },
  play: dialogShown,
});

/** Back from the public surface's sign-in page after refusing there: what happened, over the way to open it again. */
export const SocialDenied: StoryObj = settingsScreen(`/org/${ORG_ID}/settings/links?surface=social&result=denied`, {
  state: { surface: { ...SOCIAL, links: [] } },
  play: dialogShown,
});

/** The public surface, linked: the account's picture beside its handle. */
export const SocialLinked: StoryObj = {
  ...settingsScreen(`/org/${ORG_ID}/settings/links`, {
    state: {
      surface: {
        ...SOCIAL,
        links: [link({ display: "@ana_example", profileName: "Ana Example", avatarUrl: AVATAR })],
      },
    },
  }),
  tags: ["long-text"],
};
