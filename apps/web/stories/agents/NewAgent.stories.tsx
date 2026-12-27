import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { type FakeState, fakeAgentEmailOf, withRightHand } from "../../test/fake-api";
import { ADA_ID, ATLAS_ID, ORG_ID, screen } from "../app";

const meta = {
  title: "Web/Agents/New agent",
  parameters: {
    covers: {
      route: "/org/$orgId/agents/new",
      files: [
        "pages/NewAgentPage.tsx",
        "components/new-agent/NewAgentDialog.tsx",
        "components/new-agent/ImportAgentsDialog.tsx",
        "components/new-agent/AppsPicker.tsx",
        "components/new-agent/ProposalReview.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const NEW = `/org/${ORG_ID}/agents/new`;
const body = () => within(document.body);
const pause = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

/** Picks a role on the first step (QA, else `pick`), then presses Continue `times` times. */
const stepsIn =
  (times: number, pick = /^QA/) =>
  async () => {
    const [role] = await body().findAllByRole("button", { name: pick }, { timeout: 5000 });
    await userEvent.click(role as HTMLElement);
    for (let i = 0; i < times; i++) {
      await userEvent.click(await body().findByRole("button", { name: "Continue" }, { timeout: 5000 }));
      await pause(150);
    }
    await expect(await body().findByRole("heading", { level: 1 })).toBeVisible();
  };

const personal = (state: FakeState) => {
  const org = state.me?.organizations[0];
  if (org) org.mode = "personal";
  return state;
};

/** The first step: the roles to start from. */
export const Role: StoryObj = screen(NEW);
export const RoleSelected: StoryObj = screen(NEW, {
  play: async () => {
    const [role] = await body().findAllByRole("button", { name: /^QA/ }, { timeout: 5000 });
    await userEvent.click(role as HTMLElement);
    await expect(await body().findByRole("button", { name: "Continue" })).toBeEnabled();
  },
});
export const Identity: StoryObj = screen(NEW, { play: stepsIn(1) });
export const Instructions: StoryObj = screen(NEW, { play: stepsIn(2) });
export const ToolsAndAccess: StoryObj = screen(NEW, { play: stepsIn(3) });
export const WhereAndWho: StoryObj = screen(NEW, { play: stepsIn(4) });
export const ModelAndBudget: StoryObj = screen(NEW, { play: stepsIn(5) });
export const Review: StoryObj = screen(NEW, { play: stepsIn(6) });

/** From scratch: nothing prefilled, so the identity step starts empty. */
export const FromScratch: StoryObj = screen(NEW, {
  play: async () => {
    const [scratch] = await body().findAllByRole("button", { name: /^From scratch/ }, { timeout: 5000 });
    await userEvent.click(scratch as HTMLElement);
    await userEvent.click(await body().findByRole("button", { name: "Continue" }, { timeout: 5000 }));
    await expect(await body().findByRole("heading", { level: 1 })).toBeVisible();
  },
});

/** A personal workspace starts from roles for one's own day and skips tools, where and model. */
export const PersonalRole: StoryObj = screen(NEW, { state: personal });
export const PersonalIdentity: StoryObj = screen(NEW, { state: personal, play: stepsIn(1, /^Clara/) });

/** A member who may not create agents. */
export const NotAllowedMember: StoryObj = screen(NEW, {
  state: (state) => {
    const org = state.me?.organizations[0];
    if (org) org.role = "member";
    return state;
  },
});

/** Create agent over the page the person was on, opened from the team page. */
const openDialog = async () => {
  const [button] = await body().findAllByRole("button", { name: "Create agent" }, { timeout: 5000 });
  await userEvent.click(button as HTMLElement);
  return body().findByRole("dialog", { name: "Create agent" }, { timeout: 5000 });
};
/** A starting point picked in the dialog (its AI and apps come next), then Continue `times` times. */
const dialogAt = async (pick: RegExp, times = 0) => {
  const dialog = await openDialog();
  await userEvent.click(await within(dialog).findByRole("option", { name: pick }, { timeout: 5000 }));
  for (let i = 0; i < times; i++) {
    await pause(150);
    await userEvent.click(await within(dialog).findByRole("button", { name: /^Continue/ }, { timeout: 5000 }));
  }
  await pause(200);
  await expect(dialog).toBeVisible();
  return dialog;
};
/** No AI in the workspace yet: no key, no platform key, no plan. */
const noAi = (state: FakeState) => {
  state.credentials = [];
  state.defaultCredentialId = null;
  state.platformKey = false;
  return state;
};

/**
 * Its first step, how to start: New agent first and picked, the team's templates under it (ADR 0164); beside them,
 * while nothing is chosen, the workspace's right hand on the stage with a tip on making an agent, a new one every 7 s.
 */
export const Dialog: StoryObj = screen(`/org/${ORG_ID}/team`, {
  state: (state) => withRightHand(state),
  play: async () => void (await openDialog()),
});

/** A starting point pointed at on the first step: the stage beside the list shows it before it is picked. */
export const DialogPeek: StoryObj = screen(`/org/${ORG_ID}/team`, {
  state: (state) => withRightHand(state),
  play: async () => {
    const dialog = await openDialog();
    await userEvent.hover(await within(dialog).findByRole("option", { name: /^Iris/ }, { timeout: 5000 }));
    await pause(300);
  },
});

/** The second step: QA's AI and apps beside its stage, the agent introducing itself in its bubble over its badge. */
export const DialogSetup: StoryObj = screen(`/org/${ORG_ID}/team`, {
  play: async () => void (await dialogAt(/^Iris/)),
});

/** The second step with no AI connected: it sleeps until it has one, and Connect an AI is right there. */
export const DialogSetupNoAi: StoryObj = screen(`/org/${ORG_ID}/team`, {
  state: noAi,
  play: async () => void (await dialogAt(/^Iris/)),
});

/** The third step, QA's fields beside its stage: its agent in the headset, the sky's glow light in either theme. */
export const DialogQa: StoryObj = screen(`/org/${ORG_ID}/team`, {
  play: async () => void (await dialogAt(/^Iris/, 1)),
});

/** Once the workspace has departments, the third step has one to pick, none at first. */
export const DialogDepartment: StoryObj = screen(`/org/${ORG_ID}/team`, {
  state: (state) => {
    state.agentGroups = [
      { id: "g-support", name: "Support", agentIds: [ADA_ID], color: "green", icon: "message" },
      { id: "g-platform", name: "Platform reliability and developer experience", agentIds: [ATLAS_ID] },
    ];
    return state;
  },
  play: async () => {
    const dialog = await dialogAt(/^Iris/, 1);
    await userEvent.click(await within(dialog).findByRole("combobox", { name: "Department" }, { timeout: 5000 }));
    await userEvent.click(await body().findByRole("option", { name: "Support" }, { timeout: 5000 }));
    await pause(200);
  },
});

/** Who can talk to it starts at its creator alone; some people, picked right there, are the workspace's roles and people. */
export const DialogWhoTalks: StoryObj = screen(`/org/${ORG_ID}/team`, {
  play: async () => {
    const dialog = await dialogAt(/^Iris/, 1);
    await userEvent.click(await within(dialog).findByRole("combobox", { name: "Who can talk" }, { timeout: 5000 }));
    await userEvent.click(await body().findByRole("option", { name: "Only some people or roles" }, { timeout: 5000 }));
    await expect(await within(dialog).findByRole("searchbox", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** Where agents have email, its address follows its name, with a switch to leave it without one. */
export const DialogEmail: StoryObj = screen(`/org/${ORG_ID}/team`, {
  prepare: (api) => void fakeAgentEmailOf.get(api)?.on(),
  play: async () => void (await dialogAt(/^Iris/, 1)),
});

/** The third step with its look open: the fields give way to what it wears, the agent larger on its stage. */
export const DialogLook: StoryObj = screen(`/org/${ORG_ID}/team`, {
  play: async () => {
    const dialog = await dialogAt(/^Iris/, 1);
    await userEvent.click(await within(dialog).findByRole("button", { name: "Look" }, { timeout: 5000 }));
    await pause(400);
  },
});

/** New agent's last step: what it will do first (the cursor is there), then its name and role, with names to try. */
export const DialogFromScratch: StoryObj = screen(`/org/${ORG_ID}/team`, {
  play: async () => void (await dialogAt(/^New agent/, 1)),
});

/** A personal workspace's first step: New agent, then the starters for one's own day. */
export const DialogPersonal: StoryObj = screen(`/org/${ORG_ID}/team`, {
  state: (state) => withRightHand(personal(state)),
  play: async () => void (await openDialog()),
});

/** Created: the new agent (QA, in its headset) on the halo of its own sky. */
export const Created: StoryObj = screen(NEW, {
  play: async () => {
    await stepsIn(6)();
    await userEvent.click(await body().findByRole("button", { name: /^Create Iris/ }, { timeout: 5000 }));
    await expect(await body().findByRole("heading", { name: /joined the team/ }, { timeout: 8000 })).toBeVisible();
  },
});

/** The dialog's "Bring agents from another app" link opens the import dialog. */
export const ImportDialog: StoryObj = screen(`/org/${ORG_ID}/team`, {
  play: async () => {
    const dialog = await openDialog();
    await userEvent.click(
      await within(dialog).findByRole("button", { name: /Bring agents from another app/ }, { timeout: 5000 }),
    );
    await body().findByRole("dialog", { name: "Bring agents from another app" }, { timeout: 5000 });
  },
});

/** The longest name the card takes (40 characters): it wraps in its field and on the agent's badge, never cut. */
export const DialogLongName: StoryObj = screen(`/org/${ORG_ID}/team`, {
  play: async () => {
    const dialog = await dialogAt(/^New agent/, 1);
    const name = await within(dialog).findByRole("textbox", { name: "Name" }, { timeout: 5000 });
    await userEvent.clear(name);
    await userEvent.type(name, "Quartermaster of the Northern Warehouses");
    await pause(200);
  },
});
