import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { type FakeState, fakeDevicesOf } from "../../test/fake-api";
import { acmeDevices } from "../../test/fixtures/devices";
import { ADA_ID, ENG_ID, NOW, ORG_ID, screen } from "../app";
import { onPage, press } from "../plays";

const meta = {
  title: "Web/Chat/Waiting for a device",
  parameters: { covers: { route: "/org/$orgId/c/$channelId", files: ["components/devices/DeviceWaitCard.tsx"] } },
} satisfies Meta;
export default meta;

/** Ada's run in #eng parked until Ana's iPhone can take it, its computer offline since 18 minutes ago. */
const waiting = (state: "waiting" | "back") => (s: FakeState) => {
  s.messages.push({
    id: "m-wait",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "",
    mentionedAgentIds: [],
    agentRunId: "run-wait",
    createdAt: NOW.toISOString(),
    meta: {
      deviceWait: {
        runId: "run-wait",
        agentId: ADA_ID,
        device: {
          kind: "phone",
          id: "p-ana-iphone",
          name: "Ana's iPhone 15",
          platform: "ios",
          hostId: "m-imac",
          hostName: "Ana's iMac",
          ownerUserId: null,
        },
        deviceName: "Ana's iPhone 15",
        hostName: "Ana's iMac",
        reason: "offline",
        detail: null,
        lastSeenAt: new Date(NOW.getTime() - 18 * 60_000).toISOString(),
        state,
        endedAt: state === "waiting" ? null : NOW.toISOString(),
      },
    },
  } as FakeState["messages"][number]);
  return s;
};

const inEng = (state: "waiting" | "back", play?: StoryObj["play"]) =>
  screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    state: waiting(state),
    prepare: (api) => fakeDevicesOf.get(api)?.set(acmeDevices(NOW)),
    play,
  });

/** Waiting: what it waits for and why, and a ⋯ with what can be done about it. */
export const Waiting: StoryObj = inEng("waiting");

/** Use another device, in the line's ⋯: the devices that can take the work now. */
export const UseAnotherDevice: StoryObj = inEng("waiting", async () => {
  const line = await onPage('article[data-message-id="m-wait"] .rq-open');
  await userEvent.click(within(line).getByRole("button", { name: "More options" }));
  await press("Use another device", "menuitem");
  await expect(
    await within(document.body).findByRole("menuitem", { name: "Sam's MacBook Pro" }, { timeout: 5000 }),
  ).toBeVisible();
});

/** The device came back: one quiet line in place of the buttons. */
export const DeviceBack: StoryObj = inEng("back");
