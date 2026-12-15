import type { ApiClient, BrowserHandoff } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, waitFor, within } from "storybook/test";
import { fakeBrowserOf, fakeMachinesOf } from "../../test/fake-api";
import { ADA_ID, ATLAS_ID, ENG_ID, NOW, ORG_ID, screen } from "../app";
import { dialogOpen, press } from "../plays";

const meta = {
  title: "Web/Files/Computer full screen",
  parameters: {
    covers: {
      route: "/org/$orgId/dm/agent/$agentId",
      files: ["components/computer/ComputerDialog.tsx", "components/computer/dock.tsx"],
    },
  },
} satisfies Meta;
export default meta;

const dm = `/org/${ORG_ID}/dm/agent/${ADA_ID}`;

/** Ada and Atlas work on a Linux server Walter connected, their screens on. */
const onServer = async (api: ApiClient) => {
  const server = fakeMachinesOf.get(api)?.pair({ name: "Home server", os: "linux", mode: "system" });
  if (server) {
    await api.sandbox.setTarget(ORG_ID, ADA_ID, server.id);
    await api.sandbox.setTarget(ORG_ID, ATLAS_ID, server.id);
  }
  const screens = fakeBrowserOf.get(api)?.desktops;
  for (const id of [ADA_ID, ATLAS_ID])
    screens?.set(id, { available: true, reason: null, running: true, canControl: true });
};

/**
 * As a person finds it: Watch in the Computer section of the conversation's details on a wide window, the head's
 * Computer button on a phone, where the details are a sheet. The window comes with the dialogs' entrance, so it is
 * visible a moment after it is there.
 */
const openComputer = async () => {
  const entry = await waitFor(
    () => {
      const found =
        within(document.body).queryAllByRole("button", { name: "Watch" })[0] ??
        document.querySelector<HTMLElement>(".dm-computer");
      if (!found) throw new Error("no way to Ada's computer");
      return found;
    },
    { timeout: 5000 },
  );
  await userEvent.click(entry);
  await waitFor(() => dialogOpen("Ada's computer"), { timeout: 5000 });
};

const goFull = async () => {
  await openComputer();
  await press("Full screen");
  await waitFor(() => document.querySelector(".cmp-dock") ?? Promise.reject(new Error("no dock")), { timeout: 5000 });
};

/** Ada's computer in its window, over her conversation. */
export const InTheWindow: StoryObj = screen(dm, { prepare: onServer, agentScreen: true, play: openComputer });

/**
 * Full screen: the screen fills the app's window, never the display, and its head is a dock under it: Ada once, Message,
 * Take control and the ways out, in one row.
 */
export const FullScreen: StoryObj = screen(dm, { prepare: onServer, agentScreen: true, play: goFull });

/**
 * Ada at work: the full screen stands on her night (ADR 0058 §19), its dawn breathing behind the dock and more of her
 * team rising at its sides than while she waits.
 */
export const FullScreenWorking: StoryObj = screen(dm, {
  prepare: async (api) => {
    await onServer(api);
    api.agents.runs = async () => [{ id: "r-ada" }] as never;
  },
  agentScreen: true,
  play: goFull,
});

/** Worst case: an agent with a long name. The dock keeps its one row, the name cut at its end and whole in its tip. */
export const FullScreenLongName: StoryObj = screen(dm, {
  prepare: onServer,
  agentScreen: true,
  state: (state) => {
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.name = "Digital Marketing Assistant for the Commercial Team";
    return state;
  },
  play: async () => {
    const entry = await waitFor(
      () =>
        within(document.body).queryAllByRole("button", { name: "Watch" })[0] ??
        document.querySelector<HTMLElement>(".dm-computer") ??
        Promise.reject(new Error("no way to the computer")),
      { timeout: 5000 },
    );
    await userEvent.click(entry);
    await press("Full screen");
    await waitFor(() => document.querySelector(".cmp-dock") ?? Promise.reject(new Error("no dock")), { timeout: 5000 });
  },
});

/** A message to Ada without leaving her screen: Message opens a card on the dock, its width and dark as it is. */
export const FullScreenMessage: StoryObj = screen(dm, {
  prepare: onServer,
  agentScreen: true,
  play: async () => {
    await goFull();
    await press("Message");
    await waitFor(() => document.querySelector(".cmp-say") ?? Promise.reject(new Error("no message card")), {
      timeout: 5000,
    });
  },
});

/** In control in full screen: the hand-back bar takes the dock's middle. */
export const FullScreenInControl: StoryObj = screen(dm, {
  prepare: onServer,
  agentScreen: true,
  play: async () => {
    await goFull();
    await press("Take control");
    await waitFor(
      () => document.querySelector(".cmp-dock .brw-ac__back") ?? Promise.reject(new Error("no hand-back bar")),
      { timeout: 5000 },
    );
  },
});

/** The same, in the desktop app: under its title bar, the window's buttons still there. */
export const FullScreenInTheDesktopApp: StoryObj = screen(dm, {
  prepare: onServer,
  agentScreen: true,
  desktop: {},
  play: goFull,
});

const HANDOFF_ID = "h-full";

/** Ada asks Walter for help in her browser, in #eng: the card the conversation shows. */
const asked: BrowserHandoff = {
  id: HANDOFF_ID,
  agentId: ADA_ID,
  runId: "r-ask",
  machineId: "machine-1",
  kind: "ask",
  instructions: "Sign in to the ads dashboard with the test account",
  status: "pending",
  requestedForUserId: "u-walter",
  controllerUserId: null,
  note: null,
  expiresAt: new Date(NOW.getTime() + 10 * 60_000).toISOString(),
  createdAt: NOW.toISOString(),
  resolvedAt: null,
};

/**
 * From the conversation: Walter opens Ada's request in its card, then its full screen, which grows out of the card
 * into the app's window, never the display, his control kept.
 */
export const FromTheConversation: StoryObj = screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
  agentScreen: true,
  state: (state) => {
    state.messages.push({
      id: HANDOFF_ID,
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body: `Help needed in the browser: ${asked.instructions}`,
      mentionedAgentIds: [],
      agentRunId: "r-ask",
      createdAt: NOW.toISOString(),
      meta: {
        browserHandoff: asked,
        bodyCode: "browser_handoff",
        bodyParams: { instructions: asked.instructions },
      },
    } as (typeof state.messages)[number]);
    return state;
  },
  prepare: async (api) => {
    await onServer(api);
    fakeBrowserOf.get(api)?.handoffs.set(HANDOFF_ID, asked);
  },
  play: async () => {
    await press("Open here");
    await waitFor(() => document.querySelector(".brw-ac.is-control") ?? Promise.reject(new Error("not in control")), {
      timeout: 8000,
    });
  },
});
