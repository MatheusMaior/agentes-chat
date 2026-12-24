import type { Meta, StoryObj } from "@storybook/react-vite";
import { ORG_ID } from "../app";
import { settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/Notifications",
  parameters: { covers: { route: "/org/$orgId/settings/$section", files: ["components/NoticePrefs.tsx"] } },
} satisfies Meta;
export default meta;

/** Settings › Notifications, as the workspace's owner sees it. */
export const Notifications: StoryObj = {
  ...settingsScreen(`/org/${ORG_ID}/settings/notifications`),
  tags: ["long-text"],
};
