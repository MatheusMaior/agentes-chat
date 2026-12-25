import { expect, test } from "bun:test";
import type { ApiClient, VaultItem } from "@agenteschat/client";
import { show, words } from "../render";

const { VaultAccessScreen } = await import("../../src/features/vault/VaultAccessScreen");
const { VaultItemScreen } = await import("../../src/features/vault/VaultItemScreen");

const NOW = new Date().toISOString();
const team: VaultItem = {
  id: "vi-team",
  kind: "key",
  scope: "team",
  ownerUserId: null,
  title: "Payments",
  description: "",
  website: null,
  match: "exact",
  username: null,
  keyName: "ACME_API_KEY",
  keyHint: null,
  hasSecret: true,
  contact: null,
  connectionId: null,
  sourceName: null,
  accessFromConnection: false,
  access: { everyone: false, roleIds: [], userIds: [], allAgents: true, agentIds: [] },
  missing: false,
  createdByUserId: null,
  createdByAgentId: null,
  lastUsedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  can: { edit: true, delete: true },
};

const vault = (items: VaultItem[]) => ({
  server: (api: ApiClient) => {
    api.vault = {
      overview: async () => ({ items, connections: [], sources: [], canManageTeam: true }),
      item: async () => ({ ...team, uses: [] }),
    } as unknown as NonNullable<ApiClient["vault"]>;
  },
});

test("a team's key with a personal one of the same name says whose agents use", async () => {
  const line = "There is more than one ACME_API_KEY.";
  await show(<VaultItemScreen id={team.id} />, vault([team]));
  expect(words()).not.toContain(line);
  await show(<VaultItemScreen id={team.id} />, vault([team, { ...team, id: "vi-mine", scope: "personal" }]));
  expect(words()).toContain(line);
});

test("a role in an item's access says how many people hold it", async () => {
  await show(<VaultAccessScreen itemId={team.id} />, vault([team]));
  expect(words()).toMatch(/\d+ members?/);
});
