import { describe, expect, test } from "bun:test";
import type { ApiClient } from "@agenteschat/client";
import type { ReactNode } from "react";
import { fakeDashboardsOf } from "../../../web/test/fake-api";
import { ADA_ID, controls, type FakeState, GENERAL_ID, meWithRole, press, seedState, show, words } from "../render";

const { AgentsScreen } = await import("../../src/features/agents/AgentsScreen");
const { FirstAgentEmpty } = await import("../../src/features/chats/Greeting");
const { ChatScreen } = await import("../../src/features/chat/ChatScreen");
const { ConnectorsScreen } = await import("../../src/features/connectors/ConnectorsScreen");
const { BoardScreen } = await import("../../src/features/dashboards/BoardScreen");
const { DevicesScreen } = await import("../../src/features/devices/DevicesScreen");
const { DriveScreen } = await import("../../src/features/drive/DriveScreen");
const { IssuesScreen } = await import("../../src/features/issues/IssuesScreen");
const { MemoryScreen } = await import("../../src/features/memory/MemoryScreen");
const { ChatTargets } = await import("../../src/features/new/ChatTargets");
const { RoutinesScreen } = await import("../../src/features/routines/RoutinesScreen");
const { AgentAccessScreen } = await import("../../src/features/settings/AccessScreen");
const { VaultScreen } = await import("../../src/features/vault/VaultScreen");
const { WikiScreen } = await import("../../src/features/wiki/WikiScreen");

/** A workspace with nothing in it, for someone who holds these permissions and no others. */
async function empty(
  ui: ReactNode,
  permissions: string[],
  change?: (state: FakeState) => void,
  server?: (api: ApiClient) => void,
) {
  const state = seedState();
  Object.assign(state, { channels: [], dms: [], connections: [], memories: [], messages: [], scopes: {} });
  meWithRole(state, permissions);
  for (const role of state.roles ?? []) if (role.id !== "role-makers") role.permissions = [];
  change?.(state);
  await show(ui, { state, seed: false, ...(server ? { server } : {}) });
}
const nobody = (state: FakeState) => {
  state.agents = [];
  state.members = state.members.filter((m) => m.userId === state.me?.user.id);
};
const asIs = () => {};
const targets = <ChatTargets q="" onAgent={() => {}} onPerson={() => {}} onClear={() => {}} />;

/** What is offered of these, on screen now. */
const offered = (...names: string[]) => controls().filter((name) => names.includes(name));

describe("an empty place offers its first step, and its bar the +, only to who may take it", () => {
  test.each<[string, ReactNode, string[], string[], typeof nobody]>([
    ["agents", <AgentsScreen key="" />, ["create_agents"], ["Create agent", "Create my first agent"], nobody],
    ["the chats with no agent", <FirstAgentEmpty key="" />, ["create_agents"], ["Create my first agent"], nobody],
    ["Drive", <DriveScreen key="" />, ["upload_files"], ["Make a new file", "Upload file"], asIs],
    ["tasks", <IssuesScreen key="" />, ["post"], ["New task", "New task"], asIs],
    [
      "routines",
      <RoutinesScreen key="" />,
      ["manage_routines", "talk_to_agents"],
      ["New routine", "New routine"],
      asIs,
    ],
    ["the wiki", <WikiScreen key="" />, ["edit_wiki"], ["New page", "New page"], asIs],
    ["people to write to", targets, ["invite_people"], ["Invite people"], nobody],
    ["devices", <DevicesScreen key="" />, ["pair_computers"], ["Connect a device"], asIs],
  ])("%s", async (_, ui, permissions, names, change) => {
    await empty(ui, permissions, change);
    expect(offered(...names)).toEqual(names);
    await empty(ui, [], change);
    expect(offered(...names)).toEqual([]);
  });

  test("apps: anyone adds their own under Personal, and only who manages the team's adds to it", async () => {
    await empty(<ConnectorsScreen />, ["manage_connectors"]);
    await press("Team");
    expect(offered("Add an app", "Open the app store")).toHaveLength(2);
    await empty(<ConnectorsScreen />, []);
    await press("Personal");
    expect(offered("Add an app", "Open the app store")).toHaveLength(2);
    await press("Team");
    expect(offered("Add an app", "Open the app store")).toEqual([]);
  });

  test("an agent's page of apps: who edits it but adds no app to the workspace isn't sent to the store", async () => {
    const page = <AgentAccessScreen agentId={ADA_ID} />;
    await empty(page, ["manage_agents", "talk_to_agents", "manage_connectors"]);
    expect(offered("Connect an app")).toHaveLength(1);
    await empty(page, ["manage_agents", "talk_to_agents"]);
    expect(offered("Connect an app")).toEqual([]);
  });

  test.each([true, false])(
    "the Vault's team side, a board and an agent to teach follow the server's word: %p",
    async (may) => {
      await empty(<VaultScreen />, [], asIs, (api) => {
        const overview = async () => ({ items: [], connections: [], sources: [], canManageTeam: may });
        api.vault = { ...api.vault, overview } as unknown as NonNullable<typeof api.vault>;
      });
      await press(/^Team/);
      // The bar's own always adds one to Personal.
      expect(offered("New item")).toHaveLength(may ? 2 : 1);
      await empty(<BoardScreen id="b1" />, [], asIs, (api) => {
        fakeDashboardsOf.get(api)?.addBoard({ id: "b1", canEdit: may });
      });
      expect(offered("Add widget")).toHaveLength(may ? 1 : 0);
      await empty(<MemoryScreen />, ["view_all_agents"], (state) => {
        for (const agent of state.agents)
          agent.audience = { mode: may ? "everyone" : "people", userIds: ["u-ana"], roleIds: [] };
      });
      expect(offered("Talk to Ada")).toHaveLength(may ? 1 : 0);
    },
  );

  test("a conversation: who may not write there reads that messages show up, not how to start", async () => {
    for (const post of [true, false]) {
      await empty(<ChatScreen channelId={GENERAL_ID} />, [], (state) => {
        state.channels = seedState().channels.map((c) => ({ ...c, can: { ...c.can, post } as typeof c.can }));
      });
      expect(words().includes("Messages show up here")).toBe(!post);
    }
  });
});
