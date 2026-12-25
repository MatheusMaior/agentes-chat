import { expect, test } from "bun:test";
import { files, read } from "./ratchet";

/**
 * One job, one way ("One job, one way" in apps/web/AGENTS.md): the dialog that does a job is drawn by its host and a
 * few screens that hold it whole. Every other button opens it through its hook, so the job starts, reads and ends the
 * same everywhere.
 */
const JOBS: { job: string; open: string; parts: string[]; hosts: string[] }[] = [
  {
    job: "connect an AI, or sign in again",
    open: "useConnectAi() (components/connect-ai-context.tsx)",
    parts: ["ConnectAiFlow", "AddAccountDialog", "SignInAgain"],
    hosts: ["components/ConnectAi.tsx"],
  },
  {
    job: "choose who thinks for an agent",
    open: "useWhoThinks() (components/who-thinks-context.ts)",
    parts: ["AiChoiceDialog"],
    hosts: ["components/ai/WhoThinksDialog.tsx", "components/RightHandSettings.tsx", "components/team/AgentsBulk.tsx"],
  },
  {
    job: "create an agent",
    open: "useNewAgent() (components/new-agent/new-agent-context.tsx)",
    parts: ["NewAgentDialog"],
    hosts: ["components/new-agent/new-agent-context.tsx"],
  },
  {
    job: "create a channel",
    open: "the sidebar's or the command menu's New channel",
    parts: ["NewChannelDialog"],
    hosts: ["components/CommandMenu.tsx", "components/Sidebar.tsx", "components/roles/RoleChannels.tsx"],
  },
  {
    job: "connect a mailbox or a database",
    open: "useAppStore() (components/app-store-context.tsx)",
    parts: ["MailConnectFlow", "DatabaseConnectFlow"],
    hosts: ["components/AppStore.tsx", "components/Connectors.tsx", "pages/onboarding/AgentStep.tsx"],
  },
  {
    job: "connect a computer",
    open: "ConnectDialog, over the page the person is on (components/devices/ConnectDialog.tsx)",
    parts: ["ConnectDialog"],
    hosts: [
      "components/AppsDownload.tsx",
      "components/ImportFlow.tsx",
      "components/code/CodePanel.tsx",
      "components/devices/DevicePage.tsx",
      "components/devices/DevicesSection.tsx",
    ],
  },
];

const SRC = "apps/web/src/";
const sources = files(`${SRC}**/*.tsx`).map((path) => ({ path: path.slice(SRC.length), text: read(path) }));

test.each(JOBS)("$job: one dialog, opened through $open", ({ parts, hosts }) => {
  const drawn = new RegExp(`<(?:${parts.join("|")})\\b`);
  const elsewhere = sources.filter(({ path, text }) => drawn.test(text) && !hosts.includes(path)).map((s) => s.path);
  expect(elsewhere).toEqual([]);
});

test("every host still draws its job's dialog, or it leaves the list", () => {
  const gone = JOBS.flatMap(({ parts, hosts }) =>
    hosts.filter((host) => {
      const text = sources.find((s) => s.path === host)?.text ?? "";
      return !parts.some((part) => new RegExp(`<${part}\\b|\\b${part}\\b.*lazy|lazy.*\\b${part}\\b`).test(text));
    }),
  );
  expect(gone).toEqual([]);
});
