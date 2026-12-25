import type { JevKey } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import type { FakeState } from "../../test/fake-api";
import { ORG_ID, screen } from "../app";

const meta = {
  title: "Web/AI accounts/Jev",
  parameters: {
    covers: { route: "/org/$orgId/settings/$section", files: ["components/ai/Jev.tsx"] },
  },
} satisfies Meta;
export default meta;

/** `#jev` brings the card into view, as the desktop app's row does. */
const PATH = `/org/${ORG_ID}/settings/usage?tab=accounts#jev`;
const body = () => within(document.body);

const KEY: JevKey = {
  source: "settings",
  via: "typesafe",
  hint: "Q7xP",
  state: "ok",
  month: { decisions: 1240, costUsd: 0.12 },
};

/** Walter owns this self-hosted server: Jev's card is his to set up. */
const jev = (over: Partial<JevKey>) => (s: FakeState) => {
  s.jev = { ...KEY, ...over };
  return s;
};

const card = () => body().findByRole("region", { name: "Jev" }, { timeout: 5000 });

/** No key yet: why Jev helps, and Set up Jev. */
export const NoKey: StoryObj = screen(PATH, {
  state: jev({ source: null, via: null, hint: null, state: "off", month: { decisions: 0, costUsd: 0 } }),
  play: async () => {
    await card();
  },
});

/** Set up Jev: where it is paid, each with its steps to a key. */
export const SetUp: StoryObj = screen(PATH, {
  state: jev({ source: null, via: null, hint: null, state: "off", month: { decisions: 0, costUsd: 0 } }),
  play: async () => {
    await userEvent.click(within(await card()).getByRole("button", { name: "Set up Jev" }));
    await body().findByRole("radiogroup", { name: "Where you pay for Jev" }, { timeout: 5000 });
  },
});

/** A working key: its last 4 and this month's use. */
export const KeySet: StoryObj = screen(PATH, {
  state: jev({}),
  play: async () => {
    await card();
  },
});

/** A key TypeSafe refused: what to do, and where. */
export const KeyRefused: StoryObj = screen(PATH, {
  state: jev({ state: "invalid" }),
  play: async () => {
    await card();
  },
});

/** Disconnect asks first. */
export const RemoveKey: StoryObj = screen(PATH, {
  state: jev({}),
  play: async () => {
    await userEvent.click(within(await card()).getByRole("button", { name: /^Actions for/ }));
    await userEvent.click(await body().findByRole("menuitem", { name: "Disconnect" }, { timeout: 5000 }));
    await body().findByRole("dialog", { name: "Disconnect Jev?" }, { timeout: 5000 });
  },
});
