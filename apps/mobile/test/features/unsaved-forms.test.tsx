import { expect, test } from "bun:test";
import {
  type AgentGroup,
  type Machine,
  type Memory,
  type TeamAgentDraft,
  useSkills,
  type VaultItemDetail,
} from "@agenteschat/client";
import { type ComponentType, useState } from "react";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { notification } from "../../../web/test/fakes/notifications";
import {
  ADA_ID,
  ATLAS_ID,
  asked,
  ENG_ID,
  field,
  flickSheet,
  ORG_ID,
  on,
  phone,
  press,
  pressable,
  seedState,
  show,
  swipeBack,
  type,
} from "../render";

const { QuestionScreen } = await import("../../src/features/activity/QuestionScreen");
const { AgentEditScreen } = await import("../../src/features/agents/AgentEditScreen");
const { AgentProfileScreen, MemoryFix } = await import("../../src/features/agents/AgentProfileScreen");
const { NewAgentImportPreviewScreen, NewAgentImportScreen } = await import("../../src/features/agents/NewAgentScreen");
const { useAgentImport } = await import("../../src/features/agents/useAgentImport");
const { AgentEditorsScreen } = await import("../../src/features/agents/AgentEditorsScreen");
const { SetupStepScreen } = await import("../../src/features/agents/setup/SetupStepScreen");
const { EndpointForm } = await import("../../src/features/ai/EndpointForm");
const { handKeyToVault } = await import("../../src/features/chat/key-guard");
const { NewMissionScreen } = await import("../../src/features/chat/NewMissionScreen");
const { NewCodingScreen } = await import("../../src/features/coding/NewCodingScreen");
const { RenameConnectionScreen } = await import("../../src/features/connectors/ConnectionScreen");
const { NewIssueForm } = await import("../../src/features/issues/NewIssueForm");
const { AccountPage } = await import("../../src/features/me/AccountPage");
const { FeedbackSheet } = await import("../../src/features/me/FeedbackSheet");
const { SuggestPersonScreen } = await import("../../src/features/members/SuggestPerson");
const { RenameMachineScreen } = await import("../../src/features/settings/MachineScreen");
const { openTeamAdjust, TeamAdjustScreen } = await import("../../src/features/right-hand/TeamAdjustScreen");
const { InstallSkillScreen, SkillScreen } = await import("../../src/features/settings/SkillsScreen");
const { StorageScreen } = await import("../../src/features/settings/StorageScreen");
const { SectionSheetStack } = await import("../../src/features/dock/SectionSheet");
const { router } = await import("../../src/ui/navigation");
const { SectorScreen } = await import("../../src/features/team/SectorScreen");
const { VaultAccessScreen } = await import("../../src/features/vault/VaultAccessScreen");
const { VaultConnectScreen } = await import("../../src/features/vault/VaultConnectScreen");
const { VaultEnvScreen } = await import("../../src/features/vault/VaultEnvScreen");
const { VaultItemScreen } = await import("../../src/features/vault/VaultItemScreen");
const { VaultNewScreen } = await import("../../src/features/vault/VaultNewScreen");

const group = { id: "g1", name: "Support", agentIds: [ADA_ID], position: 0, leadUserId: null, backupUserId: null };
const machine = { id: "m1", name: "Studio", kind: "own", agents: [] };
const login = {
  id: "v1",
  kind: "login",
  scope: "personal",
  title: "Billing",
  description: "",
  website: "https://example.com",
  match: "exact",
  username: "ada",
  hasSecret: true,
  connectionId: null,
  access: { everyone: false, roleIds: [], userIds: [], allAgents: false, agentIds: [] },
  updatedAt: "2026-01-05T12:00:00.000Z",
  uses: [],
  can: { edit: true, delete: true },
} as unknown as VaultItemDetail;

const reconnected = { id: "c1", kind: "passwords", name: "Passwords", scope: "team", label: "", config: {} };

const passwords = {
  kind: "passwords",
  name: "Passwords",
  kinds: ["login"],
  steps: [],
  fields: [{ id: "token", label: "Token", kind: "secret", required: true }],
};
const question = notification({
  id: "q1",
  kind: "agent_question",
  waiting: true,
  source: { questionId: "q1", agentId: ATLAS_ID },
  latest: { title: "Which color?" },
});

const draft = {
  handle: "nina",
  name: "Nina",
  role: "Support",
  line: "",
  channel: "",
  instructions: "",
  firstTask: null,
};
const TeamAdjust = () => {
  useState(() => openTeamAdjust({ channelId: ENG_ID, messageId: "m1", agent: draft as unknown as TeamAgentDraft }));
  return <TeamAdjustScreen />;
};
const ReportSkill = () => {
  const report = useSkills(ORG_ID).data?.find((skill) => skill.source === "manual");
  return report ? <SkillScreen id={report.id} /> : null;
};

const open = async (Screen: ComponentType) => {
  const state = seedState();
  state.agentGroups = [group as unknown as AgentGroup];
  state.notifications = [structuredClone(question)];
  for (const agent of state.agents) if (agent.id === ATLAS_ID) agent.setup = { role: null, done: [] };
  return show(<Screen />, {
    state,
    server: (api) => {
      const own = machine as unknown as Machine;
      api.machines = { ...api.machines, list: async () => [own], rename: async () => own };
      api.vault = {
        overview: async () => ({
          items: [login],
          connections: [reconnected],
          sources: [passwords],
          canManageTeam: true,
        }),
        item: async () => login,
        create: async () => login,
        update: async () => login,
        remove: async () => {},
        connect: async () => ({ id: "c1", scope: "team", access: login.access }),
        updateConnection: async () => reconnected,
      } as unknown as NonNullable<typeof api.vault>;
      api.questions = { ...api.questions, answer: async () => ({ id: "q1" }) } as unknown as typeof api.questions;
      api.code = {
        ...api.code,
        start: async () => ({ agents: [{ agentId: ATLAS_ID, repos: ["acme/shop"], any: false }] }),
        create: async () => ({ id: "s1", agentId: ATLAS_ID, channelId: "code-1" }),
      } as unknown as typeof api.code;
    },
  });
};

const pick = async (person: string) => {
  await press(/Also some people or roles/);
  await press(person);
};

const writeSkill = async () => {
  await press("Write");
  await type("Name", "Weekly report");
  await type(/When to use/, "On Fridays.");
  await type("Instructions (Markdown)", "Only what changed.");
};

const writeOnlyItsText = () => press("Write").then(() => type("Instructions (Markdown)", "Only what changed."));

const suggest = async () => {
  await type("Email", "nina@example.com");
  await type(/^Who they are/, "She runs sales");
};

const fillLogin = async () => {
  await type("Website", "example.com");
  await type("Password", "correct horse");
};

const PASTE_FIELD = /paste/i;

/** Each form, what a person changes on it, and Save's name when saving leaves it. */
const FORMS: [string, ComponentType, () => Promise<void>, string?][] = [
  ["an agent", () => <AgentEditScreen id={ADA_ID} />, () => type("Name", "Grace"), "Save"],
  ["who edits it", () => <AgentEditorsScreen agentId={ADA_ID} />, () => pick("Walter"), "Save"],
  ["my account", AccountPage, () => type("Your @", "grace"), "OK"],
  ["a computer's name", () => <RenameMachineScreen machineId="m1" />, () => type("Computer name", "Grace"), "Save"],
  ["a department's name", () => <SectorScreen id="g1" />, () => type("Name", "Grace")],
  ["a connection's name", () => <RenameConnectionScreen id="conn-gh" />, () => type("Name", "Code"), "Save"],
  ["a new mission", () => <NewMissionScreen channelId={ENG_ID} threadId={null} />, () => type(/get done/, "Ship it")],
  ["an agent of a team not made yet", TeamAdjust, () => type("Name", "Grace")],
  ["a new Vault item", () => <VaultNewScreen scope="personal" />, () => fillLogin(), "Save"],
  ["a Vault item", () => <VaultItemScreen id="v1" />, () => type("Name", "Invoices")],
  ["who uses a Vault item", () => <VaultAccessScreen itemId="v1" />, () => press("Ada"), "Save"],
  ["a .env pasted for the Vault", () => <VaultEnvScreen scope="personal" />, () => type(/paste/, "API_KEY=made-up")],
  ["a skill's text", ReportSkill, () => press("Edit").then(() => type("Text", "Only what changed."))],
  ["a new skill, written by hand", InstallSkillScreen, writeSkill, "Install"],
  ["a new skill with only its text", InstallSkillScreen, writeOnlyItsText],
  [
    "how a new agent works",
    () => <SetupStepScreen agentId={ATLAS_ID} step="how" />,
    () => type("Instructions", "Be brief."),
    "Save",
  ],
  [
    "what a new agent may spend",
    () => <SetupStepScreen agentId={ATLAS_ID} step="how" />,
    () => type("Monthly limit", "40"),
    "Save",
  ],
  ["the answer to an agent's question", () => <QuestionScreen id="q1" />, () => type("Reply", "Blue"), "Send"],
  ["what a coding session starts on", NewCodingScreen, () => type("What to do", "Fix the cart"), "Start"],
  ["a person suggested", SuggestPersonScreen, suggest, "Send"],
  ["a suggestion with only who they are", SuggestPersonScreen, () => type(/^Who they are/, "She runs sales")],
  ["an AI provider of one's own", () => <EndpointForm orgId={ORG_ID} onDone={() => {}} />, () => type("Name", "Lab")],
  [
    "a model of one's own not added yet",
    () => <EndpointForm orgId={ORG_ID} onDone={() => {}} />,
    () => type("Add a model", "lab-1"),
  ],
  ["a password app's token", () => <VaultConnectScreen kind="passwords" />, () => type("Token", "made-up"), "Connect"],
  ["a new task", NewIssueForm, () => type("Title", "Ship it"), "Create"],
  ["agents pasted to import", NewAgentImportScreen, () => type(PASTE_FIELD, "Nina, sales")],
  ["the files' own bucket", StorageScreen, () => press("Your own storage").then(() => type("Bucket", "files"))],
];

test.each(FORMS)(
  "%s: going back with a change not saved asks, and only Discard drops it",
  async (_, Screen, change) => {
    await open(Screen);
    await change();
    await swipeBack();
    expect(phone.back).toBe(0);
    await press("Keep editing");
    expect(phone.back).toBe(0);
    await swipeBack();
    await press("Discard");
    expect(phone.back).toBe(1);
  },
);

test.each(FORMS)("%s: with nothing changed, back asks nothing", async (_, Screen) => {
  await open(Screen);
  await swipeBack();
  expect(phone.back).toBe(1);
});

test("a key the chat held back, saved in the Vault: back to the conversation, with nothing asked", async () => {
  handKeyToVault({ name: "DEPLOY_TOKEN", key: "made-up-token", ai: false });
  await open(() => <VaultNewScreen scope="personal" />);
  await press("Save");
  expect(on().queryByRole("alertdialog")).toBeNull();
  expect(phone.back).toBe(1);
});

test.each(FORMS.filter((form) => form[3]))("%s: saved, it leaves and asks nothing", async (_, Screen, change, save) => {
  await open(Screen);
  await change();
  await press(save as string);
  expect(phone.back + phone.opened.length).toBe(1);
});

/** The section's sheet slides away, whoever closed it. */
let sheetGone = async () => {};
const inSection = (Screen: ComponentType) => () => {
  const [up, setUp] = useState(true);
  sheetGone = () => act(async () => setUp(false));
  return up ? (
    <SectionSheetStack screenOptions={() => ({})}>
      <Screen />
    </SectionSheetStack>
  ) : null;
};

test("in a section's sheet, a flick with something not saved asks too, and only Discard lets the sheet go", async () => {
  await open(inSection(NewIssueForm));
  await type("Title", "Ship it");
  await flickSheet();
  expect(phone.back).toBe(0);
  await press("Keep editing");
  expect(phone.back).toBe(0);
  await flickSheet();
  await press("Discard");
  expect(phone.back).toBe(1);
});

test("in a section's sheet, a flick asks nothing once what was typed is taken back or saved", async () => {
  await open(inSection(NewIssueForm));
  await type("Title", "Ship it");
  await type("Title", "");
  await flickSheet();
  expect(phone.back).toBe(1);
});

const twoForms = () => (
  <>
    <NewIssueForm />
    <EndpointForm orgId={ORG_ID} onDone={() => {}} />
  </>
);

test("in a section's sheet, each screen with something not saved is asked about before it goes", async () => {
  await open(inSection(twoForms));
  await type("Title", "Ship it");
  await type("Name", "Lab");
  await flickSheet();
  await press("Discard");
  expect(phone.back).toBe(0);
  await press("Discard");
  expect(phone.back).toBe(1);
});

/** Where a link out of a section's sheet opens: a tab once the sheet is gone, a conversation as the sheet closes. */
const LINKS = [
  ["a tab", "/search", "/search"],
  ["a conversation", `/chat/${ENG_ID}`, `/(main)/chat/${ENG_ID}`],
] as const;
const followLink = async (href: string) => {
  await act(async () => router.navigate(href as never));
};

test.each(LINKS)(
  "a link to %s out of a section's sheet asks about what isn't saved: declined, it never opens",
  async (_, href, lands) => {
    await open(inSection(NewIssueForm));
    await type("Title", "Ship it");
    await followLink(href);
    await press("Keep editing");
    expect([phone.opened, phone.back]).toEqual([[], 0]);
    await type("Title", "");
    await sheetGone();
    expect(phone.opened).toEqual([]);

    await open(inSection(NewIssueForm));
    await type("Title", "Ship it");
    await followLink(href);
    expect(phone.opened).toEqual([]);
    await press("Discard");
    await sheetGone();
    expect(phone.opened).toEqual([lands]);
  },
);

test("a link to a tab out of a section's sheet with nothing to save closes the sheet and opens once it is gone", async () => {
  await open(inSection(NewIssueForm));
  await followLink("/search");
  expect([phone.opened, phone.back]).toEqual([[], 1]);
  await sheetGone();
  expect(phone.opened).toEqual(["/search"]);
});

test("the files' own bucket: turned on, there is nothing left to discard", async () => {
  await open(StorageScreen);
  await press("Your own storage");
  await type("Endpoint", "https://files.example.com");
  await type("Region", "auto");
  await type("Bucket", "files");
  await type("Access key", "made-up-key");
  await type("Secret", "made-up-secret");
  await press("Test connection");
  await press("Activate");
  await swipeBack();
  expect(phone.back).toBe(1);
});

test("agents pasted and imported: there is nothing left to discard", async () => {
  const Flow = () => (
    <>
      <NewAgentImportScreen />
      {useAgentImport(ORG_ID).planned ? <NewAgentImportPreviewScreen /> : null}
    </>
  );
  await open(Flow);
  const nina = { key: "nina", name: "Nina", handle: "nina", role: "Sales", instructions: "Answer the leads." };
  await type(PASTE_FIELD, JSON.stringify({ format: "agenteschat.bundle", version: 1, agents: [nina] }));
  await press("Read");
  await press(/^Import/);
  await swipeBack();
  expect(phone.back).toBe(1);
});

test("a skill installed from a link leaves without asking about one half written by hand", async () => {
  await open(InstallSkillScreen);
  await writeOnlyItsText();
  await press("GitHub link");
  await type(/./, "https://github.com/acme/skills/tree/main/report");
  await press("Install");
  expect(phone.opened).toEqual([expect.stringMatching(/^\/settings\/skills\//)]);
});

test("several skills installed from a .zip go back to the list without asking about one half written by hand", async () => {
  const both = ["report", "notes"].map((name) => ({ path: name, name, description: "On Fridays." }));
  const installed: string[] = [];
  await show(<InstallSkillScreen initialFile={{ id: "file-1", name: "skills.zip" }} />, {
    server: (api) => {
      api.skills.import = async () => ({ choices: both, skipped: [] }) as never;
      api.skills.importPickedFile = async (_org, _file, paths) => {
        installed.push(...paths);
        return both as never;
      };
    },
  });
  await writeOnlyItsText();
  await press("Upload .zip");
  await press("All");
  await press("Install");
  expect(installed).toEqual(["report", "notes"]);
  expect(phone.back).toBe(1);
});

test("a department deleted leaves without asking about the name typed on it", async () => {
  await open(() => <SectorScreen id="g1" />);
  await type("Name", "Grace");
  await press("Delete department");
  await press(/Delete/);
  expect(phone.back).toBe(1);
});

test("a Vault item deleted leaves without asking about the name typed on it", async () => {
  await open(() => <VaultItemScreen id="v1" />);
  await type("Name", "Invoices");
  await press("Delete");
  await press(/Delete/);
  expect(phone.back).toBe(1);
});

test("an AI provider of one's own, saved: its models' tests are on screen, with nothing left to discard", async () => {
  await open(() => <EndpointForm orgId={ORG_ID} onDone={() => {}} />);
  await type("Name", "Lab");
  await type("Address", "https://ai.example.com/v1");
  await type("Add a model", "lab-1");
  await press("Add");
  await press("Save and test");
  expect(pressable("Done")).not.toBeNull();
  await swipeBack();
  expect(phone.back).toBe(1);
});

test("a password app connected again leaves and asks nothing", async () => {
  await open(() => <VaultConnectScreen kind="passwords" connectionId="c1" />);
  await type("Token", "made-up");
  await press("Save");
  expect(phone.back).toBe(1);
});

test("feedback half written is there again for who wrote it when its sheet, flicked away, is opened again, and gone once sent", async () => {
  const { state } = await open(FeedbackSheet);
  await type(/./, "The list jumps");
  const other = seedState();
  Object.assign(other.me?.user ?? {}, { id: "u-someone-else" });
  await show(<FeedbackSheet />, { state: other });
  expect(field(/./).value).toBe("");
  await show(<FeedbackSheet />, { state });
  expect(field(/./).value).toBe("The list jumps");
  await press("Send");
  await show(<FeedbackSheet />, { state });
  expect(field(/./).value).toBe("");
});

test("a personal workspace's sentence about its person is asked about too, and saved leaves", async () => {
  const state = seedState();
  Object.assign(state.me?.organizations[0] ?? {}, { mode: "personal" });
  const lodi = state.agents.find((agent) => agent.id === ATLAS_ID);
  if (lodi) Object.assign(lodi, { builtin: "right_hand", setup: { role: null, done: [] } });
  await show(<SetupStepScreen agentId={ATLAS_ID} step="about" />, { state });
  await type(/about you/i, "I run a bakery");
  await swipeBack();
  await press("Keep editing");
  expect(phone.back).toBe(0);
  await press("Save");
  expect(phone.back).toBe(1);
});

const notebookPage = (content: string) => ({ content, updatedAt: null, by: null, fromOutside: false, editable: true });
const memoryOf = (text: string) => ({ id: "k1", agentId: ADA_ID, text }) as Memory;

/** The sheets over a text the workspace already holds: what opens each on the text it holds, and what its Save sends. */
const SHEETS = [
  [
    "an agent's notebook",
    "Notebook",
    async (saved: string, state = seedState()) => {
      state.notebooks = { [ADA_ID]: { shared: notebookPage(saved), mine: notebookPage("") } } as never;
      await show(<AgentProfileScreen id={ADA_ID} view="memory" />, { state });
      await press(saved);
      return state;
    },
    "memory.saveNotebook",
  ],
  [
    "an agent's memory",
    "Ada's memory",
    async (saved: string, state = seedState()) => {
      state.memories = [memoryOf(saved)];
      const props = { agentId: ADA_ID, agentName: "Ada", g: "", source: "", onSee: undefined, title: "Ada's memory" };
      await show(<MemoryFix {...props} memory={memoryOf(saved)} onDone={() => {}} />, { state });
      return state;
    },
    "memory.patch",
  ],
] as const;

test.each(SHEETS)(
  "%s: what was typed is there again after a flick, until it is discarded, saved, or the saved text changes",
  async (_, name, openOn, method) => {
    await openOn("Old text");
    expect(pressable("Discard")).toBeNull();
    await type(name, "A long rewritten text");
    await openOn("Old text");
    expect(field(name).value).toBe("A long rewritten text");
    await press("Discard");
    await openOn("Old text");
    expect(field(name).value).toBe("Old text");
    await type(name, "Another try");
    await openOn("Someone's newer text");
    expect(field(name).value).toBe("Someone's newer text");
    await type(name, "The last try");
    const state = await openOn("Someone's newer text");
    await press("Save");
    expect(asked(state, method)).toHaveLength(1);
    await openOn("Someone's newer text");
    expect(field(name).value).toBe("Someone's newer text");
  },
);
