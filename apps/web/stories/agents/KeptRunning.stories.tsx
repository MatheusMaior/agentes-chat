import type { ApiClient } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { within } from "storybook/test";
import { fakeBrowserOf, fakeMachinesOf } from "../../test/fake-api";
import { ADA_ID, ORG_ID, screen } from "../app";
import { openMenu } from "../plays";

const meta = {
  title: "Web/Agents/Kept running",
  parameters: { covers: { route: "/org/$orgId/agents/$agentId/", files: ["components/computer/KeptRunning.tsx"] } },
} satisfies Meta;
export default meta;

const hold = (id: string, what: string, until: string | null) => ({
  id,
  agentId: ADA_ID,
  machineId: "m-mini",
  what,
  why: "answers customers within a minute",
  kind: "program" as const,
  since: "2026-10-14T09:00:00.000Z",
  until,
});

/** Ada on a Mac mini that keeps two programs running for her; `canStop`: the viewer may stop them. */
const keeping = (canStop: boolean) => async (api: ApiClient) => {
  const machine = fakeMachinesOf.get(api)?.pair({ id: "m-mini", name: "Mac mini", os: "linux" });
  if (machine) await api.sandbox.setTarget(ORG_ID, ADA_ID, machine.id);
  const browser = fakeBrowserOf.get(api);
  browser?.desktops.set(ADA_ID, { available: true, reason: null, running: true });
  browser?.holds.set(ADA_ID, {
    holds: [
      hold("0193f6b4-1111-7000-8000-000000000001", "Support Telegram bot", null),
      hold("0193f6b4-1111-7000-8000-000000000002", "Webhook server for the store", "2026-10-14T18:00:00.000Z"),
    ],
    canStop,
  });
};

const agent = `/org/${ORG_ID}/agents/${ADA_ID}`;

/** The row may sit below the fold of the agent's page. */
const showRow = async () => {
  const row = await within(document.body).findByRole("list", { name: "Kept running" }, { timeout: 5000 });
  row.scrollIntoView({ block: "center" });
};

/** Ada's page: what she keeps running on her computer, under it, each with its ⋯. */
export const OnTheAgentPage: StoryObj = screen(agent, { prepare: keeping(true), play: showRow });

/** Who may only watch sees the lines, with no Stop. */
export const WatchOnly: StoryObj = screen(agent, { prepare: keeping(false), play: showRow });

/** A hold's ⋯: its Stop. */
export const StopMenu: StoryObj = screen(agent, {
  prepare: keeping(true),
  play: async () => {
    await openMenu("Actions for “Support Telegram bot”");
  },
});
