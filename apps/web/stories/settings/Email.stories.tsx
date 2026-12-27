import type { ApiClient } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { fakeAgentEmailOf } from "../../test/fake-api";
import { EMAIL_HEALTH, type FakeAgentEmail } from "../../test/fakes/agent-email";
import { type EmailDomainShown, emailDomainRefusals } from "../../test/fakes/email-domain";
import { ORG_ID } from "../app";
import { dialogOpen, press } from "../plays";
import { settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/Email",
  parameters: {
    covers: {
      route: "/org/$orgId/settings/$section",
      files: [
        "components/AgentEmailSettings.tsx",
        "components/AgentEmailHealth.tsx",
        "components/EmailDomainDialog.tsx",
        "components/AgentSwitches.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const SETTINGS = `/org/${ORG_ID}/settings/email`;
const OWN = "agents.example.org";

const mail = (change?: (fake: FakeAgentEmail) => void, suffix?: string) => (api: ApiClient) => {
  const fake = fakeAgentEmailOf.get(api);
  if (!fake) throw new Error("this fake server has no agents' email");
  fake.on(suffix, true);
  change?.(fake);
};

/** The workspace's own domain at one point of its life, and its dialog open there. */
const domainAt = (shown: EmailDomainShown, nameServers: string[] | null = null): StoryObj =>
  settingsScreen(SETTINGS, {
    prepare: mail((fake) => {
      fake.domain.nameServers = nameServers;
      fake.domain.show(shown, OWN);
    }),
    play: async () => {
      await press(/^agents\.example\.org/);
      await dialogOpen();
    },
  });

/** Settings › Workspace › Agents' email: the domain of the agents' addresses, and which agents have one. */
export const Email: StoryObj = { ...settingsScreen(SETTINGS, { prepare: mail() }), tags: ["long-text"] };

/** Too many came back as spam: no agent sends for now, over a long domain of the workspace's own. */
export const Paused: StoryObj = settingsScreen(SETTINGS, {
  prepare: mail((fake) => {
    fake.health = EMAIL_HEALTH.complaintPaused;
    fake.domain.show("used", "assistants.northwind-industries-holdings.example.com");
  }, "@northwind-industries-ltd.agents.example.com"),
});

/** The switch of all agents asks once before it takes every address offline. */
export const AllOff: StoryObj = settingsScreen(SETTINGS, {
  prepare: mail(),
  play: async () => {
    await press("All agents", "switch");
    await dialogOpen("Turn off email for all agents?");
  },
});

/** A domain whose email goes somewhere else already: why, and a subdomain to use in its place. */
export const DomainRefused: StoryObj = settingsScreen(SETTINGS, {
  prepare: mail((fake) => {
    fake.domain.refuse = emailDomainRefusals.hasEmail("example.org");
  }),
  play: async () => {
    await press("Use your own domain");
    const dialog = within(await dialogOpen("Use your own domain"));
    await userEvent.type(dialog.getByRole("textbox"), "example.org");
    await userEvent.click(dialog.getByRole("button", { name: "Continue" }));
    await dialog.findByRole("button", { name: "Use agents.example.org" }, { timeout: 5000 });
  },
});

export const DomainMaking: StoryObj = domainAt("making");
export const DomainRecords: StoryObj = { ...domainAt("pending"), tags: ["long-text"] };
/** Managed where one file brings every record in. */
export const DomainRecordsFile: StoryObj = domainAt("pending", ["ada.ns.cloudflare.com"]);
/** Managed where they are pasted as text. */
export const DomainRecordsPaste: StoryObj = domainAt("pending", ["ns-1.awsdns-01.org"]);
/** Managed where each is added by hand. */
export const DomainRecordsLink: StoryObj = domainAt("pending", ["dns1.registrar-servers.com"]);
/** Someone else asked for the domain too: one more record shows whose it is. */
export const DomainProof: StoryObj = domainAt("proof");
/** Another mail server is in front of the domain's own record. */
export const DomainConflict: StoryObj = domainAt("conflict");
/** The same with ours still to add. */
export const DomainConflictMissing: StoryObj = domainAt("conflictMissing", ["ada.ns.cloudflare.com"]);
export const DomainReady: StoryObj = domainAt("ready");
export const DomainMoving: StoryObj = domainAt("moving");
export const DomainUsed: StoryObj = domainAt("used");
/** A record went missing: only what to put back. */
export const DomainBroken: StoryObj = domainAt("broken");
/** No record brings it back. */
export const DomainLost: StoryObj = domainAt("lost");
/** Its records never came. */
export const DomainExpired: StoryObj = domainAt("expired");
/** It worked, its records were gone for 30 days, and the agents went back. */
export const DomainLetGo: StoryObj = domainAt("letGo");

export const DomainRemove: StoryObj = settingsScreen(SETTINGS, {
  prepare: mail((fake) => void fake.domain.show("used", OWN)),
  play: async () => {
    await press(/^agents\.example\.org/);
    await press("Remove domain");
    await dialogOpen(`Remove ${OWN}?`);
  },
});
