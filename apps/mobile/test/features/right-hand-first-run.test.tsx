import { expect, test } from "bun:test";
import type { Agent, OrgStanding } from "@agenteschat/client";
import { LODI_ID, withRightHand } from "../../../web/test/fake-api";
import { controls, seedState, show, words } from "../render";

const { FirstRunCard } = await import("../../src/features/right-hand/FirstRun");
const { Platform } = await import("react-native");

const WHO = {
  ios: "Whoever runs this workspace can sort this out.",
  android: "Choose one on the web, at agentes.chat.",
};

/** The right hand's checklist on the Cloud, for its owner, on this hold. */
async function onHold(reason: string | null) {
  const setup = { role: null, done: [] };
  const state = withRightHand(seedState(), { setup });
  state.aiStatus = { any: false, agents: [] };
  const org = state.me?.organizations[0];
  if (org && reason) org.standing = { state: "hold", reason } as OrgStanding;
  await show(<FirstRunCard agent={state.agents.find((a) => a.id === LODI_ID) as Agent} channelId="dm-lodi" />, {
    state,
    server: (api) => {
      const { computerSetup } = api.machines;
      api.machines.computerSetup = async (orgId) => ({ ...(await computerSetup(orgId)), mode: "external" });
    },
  });
}

/** What a row offers: its name, off when nothing happens on a press. */
const row = (start: string) => controls().filter((name) => name.startsWith(start));

test.each(["ios", "android"] as const)(
  "waiting for its first plan, on %s it leads with the plan in words only: where it is sorted out, with no way to pay",
  async (os) => {
    const was = Platform.OS;
    try {
      Object.assign(Platform, { OS: os });
      await onHold("payment");
      // The one row there, with nothing to press.
      expect(controls()).toEqual([expect.stringMatching(/^Turn the team on\..*\(off\)$/)]);
      expect(words()).toContain(WHO[os]);
    } finally {
      Object.assign(Platform, { OS: was });
    }
  },
);

test.each(["unpaid", "ended"])(
  "on any other hold (%s) there is no plan row: the AI's says what waits for it",
  async (reason) => {
    await onHold(reason);
    expect(row("Turn the team on.")).toEqual([]);
    expect(row("A plan signs in on the workspace's computer")).toEqual([expect.stringMatching(/\(off\)$/)]);
    expect(words()).toContain(WHO.ios);
  },
);

test("on no hold it asks for an AI, and says nothing of a plan of ours", async () => {
  await onHold(null);
  expect(row("Connect an AI.")).toEqual([expect.not.stringMatching(/\(off\)$/)]);
  expect(words()).not.toContain("agentes.chat plan");
});
