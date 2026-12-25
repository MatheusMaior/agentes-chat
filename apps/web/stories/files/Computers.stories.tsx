import type { ApiClient, BrowserHandoff, BrowserHandoffStatus } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { ADA_ID, ENG_ID, fakeBrowserOf, fakeMachinesOf, NOW, ORG_ID } from "../../test/fake-api";
import { dialogOpen, press, pressRow } from "../plays";
import { filesScreen as screen } from "./page";

const meta = {
  title: "Web/Files/Computers and browser",
  parameters: {
    covers: {
      route: "/org/$orgId/agents/$agentId/",
      files: [
        "components/AgentComputer.tsx",
        "components/computer/ComputerDialog.tsx",
        "components/browser/BrowserCard.tsx",
        "components/browser/BrowserHandoffCard.tsx",
        "components/browser/MachineBrowserCard.tsx",
        "components/browser/BrowserProfiles.tsx",
        "components/ComputerQueue.tsx",
        "pages/agent/Work.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const agent = `/org/${ORG_ID}/agents/${ADA_ID}`;

/** Ada on a MacBook that Walter connected, its browser turned on. */
const pairMac = async (api: ApiClient) => {
  const mac = fakeMachinesOf.get(api)?.pair({
    id: "machine_1",
    name: "MacBook",
    os: "darwin",
    access: { folders: [], tools: { claude: true, codex: true, commands: true, browser: true } },
    browser: { available: true, version: "1", chrome: null, reason: null },
  });
  if (mac) await api.sandbox.setTarget(ORG_ID, ADA_ID, mac.id);
};

/** The same agent on a connected MacBook, with a browser. */
export const AgentOnMac: StoryObj = screen(agent, { prepare: (api) => pairMac(api) });

/** Change where the agent works: the chevron on its Computer row. */
export const ChangeComputerDialog: StoryObj = screen(agent, {
  prepare: (api) => pairMac(api),
  play: async () => {
    await press("Change computer");
    await dialogOpen();
  },
});

/** Change the browser: browse any site, some, or none. */
export const ChangeBrowserDialog: StoryObj = screen(agent, {
  prepare: (api) => pairMac(api),
  play: async () => {
    await pressRow("Browser");
    await dialogOpen();
  },
});

/** Change who thinks: the account's row under the model opens it. */
export const ChangeBrainDialog: StoryObj = screen(agent, {
  prepare: (api) => pairMac(api),
  play: async () => {
    await pressRow("Account", "Thinks with");
    await dialogOpen();
  },
});

const HANDOFF_ID = "h-card";
const inChannel = `/org/${ORG_ID}/c/${ENG_ID}`;

const handoffOf = (status: BrowserHandoffStatus, expiresInMinutes: number): BrowserHandoff => ({
  id: HANDOFF_ID,
  agentId: ADA_ID,
  runId: "r-ask",
  machineId: "machine-1",
  kind: "ask",
  instructions: "Sign in to the dashboard with the test account",
  status,
  requestedForUserId: "u-walter",
  controllerUserId: null,
  note: null,
  expiresAt: new Date(NOW.getTime() + expiresInMinutes * 60_000).toISOString(),
  createdAt: NOW.toISOString(),
  resolvedAt: status === "pending" ? null : NOW.toISOString(),
});

/** #eng shows Ada's request for help in its browser, the message and the server's copy of the request. */
const requestIn = (status: BrowserHandoffStatus, minutes: number, play?: StoryObj["play"]) => {
  const handoff = handoffOf(status, minutes);
  return screen(inChannel, {
    state: (state) => {
      state.messages.push({
        id: HANDOFF_ID,
        channelId: ENG_ID,
        threadId: null,
        author: { type: "agent", id: ADA_ID },
        body: `Help needed in the browser: ${handoff.instructions}`,
        mentionedAgentIds: [],
        agentRunId: "r-ask",
        createdAt: NOW.toISOString(),
        meta: {
          browserHandoff: handoff,
          bodyCode: "browser_handoff",
          bodyParams: { instructions: handoff.instructions },
        },
      } as (typeof state.messages)[number]);
      return state;
    },
    prepare: (api) => {
      fakeBrowserOf.get(api)?.handoffs.set(HANDOFF_ID, handoff);
    },
    play,
  });
};

/** Ada asks for help in its browser and waits for a person. */
export const BrowserRequestWaiting: StoryObj = requestIn("pending", 10);

/** Nobody opened it in time. */
export const BrowserRequestExpired: StoryObj = requestIn("expired", -1);

/** The person did what was asked and handed the browser back. */
export const BrowserRequestDone: StoryObj = requestIn("done", 10);

/** Open here: the card turns into the browser for the person to drive, while it connects. */
export const BrowserRequestOpen: StoryObj = requestIn("pending", 10, async () => {
  await press("Open here");
});
