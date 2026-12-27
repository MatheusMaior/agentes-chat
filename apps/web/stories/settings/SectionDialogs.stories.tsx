import type { ApiClient, AuditRow, GitHubAppInstallation } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { rememberPublicUrl } from "@/lib/public-origin";
import { type FakeState, fakeAppsOf, OPENROUTER_KEY, OPENROUTER_MODELS } from "../../test/fake-api";
import { ADA_ID, ATLAS_ID, ENG_ID, GENERAL_ID, NOW, ORG_ID } from "../app";
import { dialogOpen, press, pressInRow } from "../plays";
import { settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/Section dialogs",
  parameters: {
    covers: {
      route: "/org/$orgId/settings/$section",
      files: [
        "components/Audit.tsx",
        "components/AutoModels.tsx",
        "components/AiApps.tsx",
        "components/IntegrationApps.tsx",
        "components/GifKeyCard.tsx",
        "components/GitHubAppPanel.tsx",
        "components/ImportFlow.tsx",
        "components/ImportSheet.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const settings = (section: string) => `/org/${ORG_ID}/settings/${section}`;
const page = () => within(document.body);
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const edit = (change: (s: FakeState) => void) => (s: FakeState) => {
  change(s);
  return s;
};

const row = (over: Partial<AuditRow> & Pick<AuditRow, "id">): AuditRow => ({
  at: ago(5),
  actor: { type: "agent", id: ADA_ID, name: "Ada" },
  action: "tool.call",
  target: { type: "tool", id: "create_issue" },
  details: { kind: "internal", behind: "person", input: {} },
  runId: "run-1",
  channelId: GENERAL_ID,
  channel: { id: GENERAL_ID, name: "general", kind: "channel" },
  onBehalfOf: { id: "u-walter", name: "Walter" },
  outcome: "done",
  approval: null,
  secret: null,
  ...over,
});

const AUDIT: AuditRow[] = [
  row({
    id: "a2",
    actor: { type: "agent", id: ATLAS_ID, name: "Atlas" },
    target: { type: "tool", id: "drive_delete" },
    details: {
      kind: "internal",
      behind: "person",
      reason: "Not allowed: Atlas lacks the scope drive:write",
      refusal: "noAccess",
      input: { file: "contracts-2025.pdf", apiKey: "***" },
    },
    outcome: "refused",
  }),
  row({ id: "a1", at: ago(30) }),
];

/** Audit: a row opened beside the list, and its ⋯. */
export const AuditRowMenu: StoryObj = settingsScreen(settings("audit"), {
  state: edit((s) => {
    s.audit = AUDIT;
  }),
  play: async () => {
    const [first] = await waitFor(
      () => {
        const rows = [...document.querySelectorAll<HTMLElement>(".audit-row")];
        if (rows.length === 0) throw new Error("no audit rows yet");
        return rows;
      },
      { timeout: 5000 },
    );
    await userEvent.click(first as HTMLElement);
    const panel = await page().findByRole("complementary", { name: "Audit detail" }, { timeout: 5000 });
    await userEvent.click(within(panel).getByRole("button", { name: "More" }));
    await page().findByRole("menu", {}, { timeout: 5000 });
  },
});

/** Usage › AI accounts with an OpenRouter key: the models Automatic picks from, per size of task. */
export const AutoModels: StoryObj = settingsScreen(settings("usage?tab=accounts"), {
  state: edit((s) => {
    s.extraModels = [...(s.extraModels ?? []), ...OPENROUTER_MODELS];
    s.credentials.push(OPENROUTER_KEY);
  }),
  play: async () => {
    await pressInRow("Models for Automatic", /^Choose/);
    await dialogOpen("Models for Automatic");
  },
});

const withClaude = (api: ApiClient) => {
  fakeAppsOf.get(api)?.connect({ name: "Claude", host: "claude.ai", brand: "claude", lastUsedAt: ago(15) });
};

/** AI apps › Connect an AI app: the apps to pick from. */
export const ConnectAiApp: StoryObj = settingsScreen(settings("apps"), {
  play: async () => {
    await press("Connect an AI app");
    await dialogOpen("Connect an AI app");
  },
});

/** AI apps: a connected app's ⋯. */
export const AiAppMenu: StoryObj = settingsScreen(settings("apps"), {
  prepare: withClaude,
  play: async () => {
    await press("Options for Claude");
    await page().findByRole("menu", {}, { timeout: 5000 });
  },
});

/** AI apps › Create token: a name, the access and how long it lasts. */
export const CreateToken: StoryObj = settingsScreen(settings("apps"), {
  prepare: withClaude,
  play: async () => {
    await press("Create token");
    await dialogOpen();
  },
});

/**
 * The page learns the server's public address as the app's start does: the catalog is served on a random local port,
 * which the addresses would show otherwise.
 */
const publicUrl = () => rememberPublicUrl("https://agentes.example.com");

/** Integrations › Connect an integration: its name, colour, channels and webhook. */
export const ConnectIntegration: StoryObj = settingsScreen(settings("integrations"), {
  prepare: publicUrl,
  play: async () => {
    await press("Connect an integration");
    await dialogOpen();
  },
});

/** Integrations: an integration's ⋯ (edit, new token, revoke, remove). */
export const IntegrationMenu: StoryObj = settingsScreen(settings("integrations"), {
  prepare: (api) => {
    publicUrl();
    return api.integrationApps?.create(ORG_ID, {
      name: "Deploy bot",
      color: "green",
      channels: [{ channelId: ENG_ID, canPost: true }],
    });
  },
  play: async () => {
    await press("Actions for Deploy bot");
    await page().findByRole("menu", {}, { timeout: 5000 });
  },
});

/** GIFs and stickers: removing this server's GIPHY key asks first. */
export const RemoveGifKey: StoryObj = settingsScreen(settings("media"), {
  state: edit((s) => {
    s.gifKey = { source: "settings", hint: "c0de", state: "ok" };
  }),
  play: async () => {
    const buttons = await page().findAllByRole("button", { name: "Delete" }, { timeout: 5000 });
    await userEvent.click(buttons.at(-1) as HTMLElement);
    await dialogOpen("Delete the GIPHY key?");
  },
});

const installation = (login: string, over: Partial<GitHubAppInstallation> = {}): GitHubAppInstallation => ({
  id: `00000000-0000-4000-8000-${String(login.length).padStart(12, "0")}`,
  installationId: 100 + login.length,
  accountLogin: login,
  accountType: "Organization",
  repositorySelection: "all",
  suspended: false,
  manageUrl: `https://github.com/organizations/${login}/settings/installations/${100 + login.length}`,
  createdAt: "2026-10-01T12:00:00.000Z",
  ...over,
});

/** Connectors › GitHub repositories: removing the app from an account asks first. */
export const RemoveGitHubAccount: StoryObj = settingsScreen(settings("connectors"), {
  state: edit((s) => {
    s.githubApp = {
      installable: true,
      installations: [
        installation("acme"),
        installation("octo-labs", { accountType: "User", repositorySelection: "selected" }),
      ],
    };
  }),
  play: async () => {
    await press("Remove acme");
    await dialogOpen("Remove the app from acme?");
  },
});

/** Import › I have a file or link: the sheet with the drop zone and the paste field. */
export const ImportFromFile: StoryObj = settingsScreen(settings("import"), {
  play: async () => {
    await press("I have a file or link");
    await dialogOpen();
  },
});

/** Import › who comes: each agent's department at its row's end, the workspace's own with its mark. */
export const ImportWhoComes: StoryObj = settingsScreen(settings("import"), {
  state: edit((s) => {
    s.agentGroups = [{ id: "g-support", name: "Support", agentIds: [ADA_ID], color: "green", icon: "message" }];
  }),
  play: async () => {
    await press("I have a file or link");
    const agent = (name: string, role: string, department?: string) => ({ key: name, name, role, department });
    const bundle = {
      format: "agenteschat.bundle",
      version: 1,
      source: { app: "claude", ref: "team", name: "Team" },
      agents: [
        agent("Remy", "Answers customers", "Support"),
        agent("Otis", "Reviews code", "Platform reliability and developer experience"),
        agent("Tess", "Writes the news"),
      ],
    };
    const file = new File([JSON.stringify(bundle)], "agentes-chat-export.json", { type: "application/json" });
    const input = (await dialogOpen()).querySelector<HTMLInputElement>('input[type="file"]');
    await userEvent.upload(input as HTMLInputElement, file);
    await expect(await page().findByText("Reviews code", {}, { timeout: 5000 })).toBeVisible();
  },
});
