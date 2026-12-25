import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { jsxTags } from "../../web/test/jsx-scan";
import { ORG_ID, on, phone, press, pressable, seedState, show, words } from "./render";

const { Platform } = await import("react-native");
const { CommandBlock } = await import("../src/features/settings/parts");
const { ConnectScreen } = await import("../src/features/devices/ConnectScreen");
const { WebhookCard } = await import("../src/features/routines/WebhookCard");

test.each([
  ["ios", "26.0", true],
  ["android", 32, true],
  ["android", 33, false],
] as const)("%s %p: the app says a text was copied only where the system doesn't", async (os, version, says) => {
  const before = { OS: Platform.OS, Version: Platform.Version };
  Object.assign(Platform, { OS: os, Version: version });
  // The system is read once, as the module loads.
  const fresh = `../src/features/shared/parts.tsx?${os}-${version}`;
  const { copyText } = (await import(fresh)) as typeof import("../src/features/shared/parts");
  Object.assign(Platform, before);
  let said = false;
  phone.copied = [];
  expect(await copyText("made-up", { confirm: () => (said = true) })).toBe(true);
  expect(said).toBe(says);
  expect(phone.copied).toEqual(["made-up"]);
});

test("a token to copy is kept out of the system's preview of the copy, and its button says so only once copied", async () => {
  await show(<CommandBlock command="made-up-token" copiedTitle="Token copied." sensitive />);
  await press("Copy");
  expect(phone.copied).toEqual([{ secret: "made-up-token" }]);
  expect(words()).toContain("Token copied.");
  expect(pressable("Copied")).not.toBeNull();
  await show(<CommandBlock command="agentes update" />);
  await press("Copy");
  expect(phone.copied).toEqual(["agentes update"]);
  expect(words()).toContain("Command copied.");
  await show(<CommandBlock command="agentes update" />);
  phone.refusesCopy = true;
  await press("Copy");
  expect(words()).not.toContain("copied");
  expect(pressable("Copied")).toBeNull();
});

test("a webhook's address, which starts its agent, is a secret to copy, and so is the example request that holds it", async () => {
  const state = seedState();
  const { api } = await show(null, { state });
  const routine = await api.routines.create(ORG_ID, {
    name: "Paid orders",
    agentId: state.agents[0]?.id ?? "",
    prompt: "Check the order.",
    target: { type: "dm" },
    trigger: { type: "webhook" },
  });
  const copyAt = async (place: 0 | -1) => {
    await press(
      on()
        .getAllByRole("button", { name: /^Cop(y|ied)$/ })
        .at(place) as HTMLElement,
    );
    return phone.copied.at(-1);
  };
  await show(<WebhookCard routine={routine} runs={[]} />, {
    state,
    server: (server) => {
      const { newHookSecret } = api.routines;
      const secret = "made-up-secret";
      server.routines = {
        ...api.routines,
        newHookSecret: async (org, id) => ({ ...(await newHookSecret(org, id)), secret }),
      };
    },
  });
  expect(await copyAt(0)).toEqual({ secret: expect.stringMatching(/^https:/) });
  expect(await copyAt(-1)).toEqual({ secret: expect.stringMatching(/^curl /) });
  await press("Require a signature");
  expect(await copyAt(-1)).toEqual({ secret: expect.stringContaining("SECRET='made-up-secret'") });
});

test("the line that connects a computer carries a one-time code: it is a secret to copy", async () => {
  const command = "curl -fsSL https://example.com/connect | sh -s -- made-up-code";
  await show(<ConnectScreen kind="server" />, {
    server: (server) => {
      server.devices = {
        ...server.devices,
        createLink: async () => ({
          id: "l1",
          code: "made-up-code",
          expiresAt: "2099-01-01T00:00:00.000Z",
          commands: { unix: command, windows: command },
        }),
        link: async () => ({ status: "waiting" }),
      };
    },
  });
  await press("Copy");
  expect(phone.copied).toEqual([{ secret: command }]);
});

/**
 * What the phone copies in the open: a command, an address meant to be passed on, words already on the screen. A new
 * copy fails here until someone says which it is: `sensitive` (a token, a code, an address that acts by itself), or one
 * more line in this list.
 */
const PLAIN = [
  "features/agents/AgentEmailScreen.tsx: address",
  "features/agents/CodingSettings.tsx: example",
  "features/agents/ImportAgents.tsx: text",
  "features/agents/ImportAgents.tsx: EXPORT_PROMPT",
  "features/ai/ConnectAiSteps.tsx: way.command",
  "features/browser/BrowserCard.tsx: text",
  "features/calls/MeetingCard.tsx: TEAMS_BOTS_SETTING",
  "features/chat/CodeCard.tsx: text",
  "features/chat/TableCard.tsx: tsvOf(table)",
  "features/chat/sheets.tsx: text",
  "features/connectors/ComputerHandoff.tsx: link",
  "features/connectors/GitHubApp.tsx: url",
  "features/connectors/OwnClient.tsx: redirectUri",
  "features/connectors/PluginFlow.tsx: value",
  "features/devices/BrowserScreen.tsx: BROWSER_EXTENSION_STORE_URL",
  "features/files/DocumentViewer.tsx: text.data",
  "features/files/PublicLink.tsx: publicUrl",
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the copied expression, as written
  'features/files/ShareSheet.tsx: `${serverUrl().replace(/\\/+$/, "")}${filePath(orgId, a.id)}`',
  "features/live-files/spreadsheet/SpreadsheetScreen.tsx: clip.tsv",
  "features/members/InviteEdit.tsx: url",
  "features/members/InvitePeople.tsx: shown.url",
  "features/members/InviteSheets.tsx: url",
  "features/members/InvitesScreen.tsx: link.url",
  "features/members/InvitesScreen.tsx: url",
  "features/onboarding/AskSheet.tsx: text",
  "features/onboarding/AskSheet.tsx: prompt",
  "features/report/ReportProblemSheet.tsx: text",
  "features/routines/RoutineScreen.tsx: text",
  "features/settings/AppsScreen.tsx: data.serverUrl",
  "features/settings/AuditScreen.tsx: row.id",
  "features/settings/EmailDomainScreen.tsx: text",
  "features/settings/IntegrationsScreen.tsx: addresses.api",
  "features/settings/IntegrationsScreen.tsx: addresses.mcp",
  "features/settings/MachineScreen.tsx: RUNNER_UPDATE_COMMAND",
  "features/settings/MachineScreen.tsx: pairCommand(serverUrl())",
  "features/settings/MachineScreen.tsx: RUNNER_DOCTOR_COMMAND",
  'features/settings/MachineScreen.tsx: toolOnCommand(m, "browser")',
  "features/settings/MachineScreen.tsx: command",
  "features/settings/MachineScreen.tsx: DESKTOP_TURN_ON",
  "features/settings/MachineScreen.tsx: command",
  "features/settings/MachineScreen.tsx: grant",
  "features/settings/parts.tsx: command",
  "features/shared/ScreenError.tsx: text",
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the copied expression, as written
  "features/wiki/WikiScreen.tsx: `[[${p.title}]]`",
];

test("whatever is copied is marked a secret, or is known to be none", () => {
  const src = join(import.meta.dir, "../src");
  const plain: string[] = [];
  let secrets = 0;
  for (const file of readdirSync(src, { recursive: true, encoding: "utf8" }).sort()) {
    if (!/\.tsx?$/.test(file)) continue;
    const code = readFileSync(join(src, file), "utf8");
    const copies = [
      ...jsxTags(code, "CommandBlock").map(({ props }) => ({
        what: /command=\{([\s\S]*?)\}\s*(?:\w+(?:=|\s|$)|\/|$)/.exec(props)?.[1],
        said: props,
      })),
      ...[...code.matchAll(/(?<!function )\b(?:copyText|setStringAsync)\(\s*([^\n]*)/g)].map((m) => ({
        what: /^(?:`(?:[^`])*`|\w+\([^)]*\)|[^,)])*/.exec(m[1] ?? "")?.[0],
        said: code.slice(m.index, m.index + 200).split(");")[0] ?? "",
      })),
    ];
    for (const { what = "?", said } of copies) {
      if (/\bsensitive\b(?!(?:=\{|: )false)/.test(said)) secrets++;
      else plain.push(`${file}: ${what.trim()}`);
    }
  }
  expect(plain).toEqual(PLAIN);
  expect(secrets).toBeGreaterThan(10);
});
