import type { ApiClient, VaultItem, VaultItemDetail, VaultOverview } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { ADA_ID, ORG_ID, screen } from "../app";

const meta = {
  title: "Web/AI accounts/Vault",
  parameters: {
    covers: {
      route: "/org/$orgId/settings/$section",
      files: [
        "components/vault/VaultSection.tsx",
        "components/vault/VaultItemDialog.tsx",
        "components/vault/VaultNewDialog.tsx",
        "components/vault/VaultCertificate.tsx",
        "components/vault/VaultAccess.tsx",
        "components/vault/VaultBulk.tsx",
        "components/vault/VaultConnections.tsx",
        "components/vault/VaultEnvDialog.tsx",
        "components/vault/VaultImportDialog.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const PATH = `/org/${ORG_ID}/settings/vault`;
const STAMP = "2026-10-14T13:00:00.000Z";

const access = (patch: Partial<VaultItem["access"]> = {}): VaultItem["access"] => ({
  everyone: true,
  roleIds: [],
  userIds: [],
  allAgents: false,
  agentIds: [],
  ...patch,
});

const item = (patch: Partial<VaultItem> & Pick<VaultItem, "id" | "kind" | "title">): VaultItem => ({
  scope: "team",
  ownerUserId: null,
  description: "",
  website: null,
  match: "exact",
  username: null,
  keyName: null,
  keyHint: null,
  hasSecret: patch.kind !== "contact",
  contact: null,
  connectionId: null,
  sourceName: null,
  accessFromConnection: false,
  access: access(),
  missing: false,
  createdByUserId: "u-walter",
  createdByAgentId: null,
  lastUsedAt: null,
  createdAt: STAMP,
  updatedAt: STAMP,
  can: { edit: true, delete: true },
  ...patch,
});

const LOGIN = item({
  id: "vi-login",
  kind: "login",
  title: "Acme mail",
  website: "https://mail.acme.example",
  username: "walter@example.com",
  access: access({ agentIds: [ADA_ID] }),
});
const KEY = item({
  id: "vi-key",
  kind: "key",
  title: "Payments",
  keyName: "ACME_API_KEY",
  keyHint: "a1b2",
  description: "Test mode",
});
const CERTIFICATE = item({
  id: "vi-certificate",
  kind: "certificate",
  title: "Company certificate",
  keyName: "ACME_SIGNING",
  keyHint: "acme.pfx",
  description: "Signs the desktop app before a release",
  access: access({ allAgents: true }),
});
const CONTACT = item({
  id: "vi-contact",
  kind: "contact",
  scope: "personal",
  ownerUserId: "u-walter",
  title: "Billing details",
  description: "Invoices for the main office",
  access: access({ everyone: false, allAgents: true }),
});

const overview = (patch: Partial<VaultOverview> = {}): VaultOverview => ({
  items: [LOGIN, KEY, CERTIFICATE, CONTACT],
  connections: [
    {
      id: "vc-1",
      kind: "onepassword",
      name: "1Password",
      scope: "team",
      ownerUserId: null,
      label: "Agents",
      config: { vaultName: "Agents" },
      access: access(),
      status: "ready",
      errorCode: null,
      itemCount: 3,
      syncedAt: STAMP,
      can: { edit: true },
    },
  ],
  sources: [
    {
      kind: "onepassword",
      name: "1Password",
      kinds: ["login", "key"],
      steps: ["Create a vault", "Create a service account", "Paste the token"],
      fields: [{ id: "token", kind: "secret", label: "Service account token", required: true }],
    },
  ],
  canManageTeam: true,
  ...patch,
});

/** A Vault over `data`: the lists and an item's details; every write is accepted and forgotten. */
const vaultOf = (data: VaultOverview) => (api: ApiClient) => {
  const find = (id: string) => {
    const found = data.items.find((i) => i.id === id);
    if (!found) throw new Error(`no vault item ${id}`);
    return found;
  };
  const vault = {
    overview: async () => structuredClone(data),
    item: async (_org: string, id: string): Promise<VaultItemDetail> => ({
      ...structuredClone(find(id)),
      contact: id === CONTACT.id ? { fullName: "João", city: "Springfield" } : null,
      uses: [],
      unreadable: false,
    }),
  };
  (api as { vault?: unknown }).vault = { ...api.vault, ...vault };
};

const normal = { prepare: vaultOf(overview()) };

/** The Vault's team list: a login, a key, and what each agent may use. */
export const Team: StoryObj = screen(PATH, normal);

/** Nothing saved yet. */
export const Empty: StoryObj = screen(PATH, { prepare: vaultOf(overview({ items: [], connections: [] })) });

/** A member who may not manage the team's items. */
export const Member: StoryObj = screen(PATH, {
  state: (s) => {
    if (s.me?.organizations[0]) s.me.organizations[0].role = "member";
    return s;
  },
  prepare: vaultOf(overview({ canManageTeam: false, items: [{ ...LOGIN, can: { edit: false, delete: false } }, KEY] })),
});

/** Titles, usernames and sites that do not fit, and a long list. */
export const LongTitles: StoryObj = {
  ...screen(PATH, {
    prepare: vaultOf(
      overview({
        items: [
          item({
            id: "vi-long",
            kind: "login",
            title: "Quarterly tax filing portal for the regional subsidiaries and their auditors",
            website: "https://very-long-subdomain-for-the-regional-subsidiaries.portal.example.com/sign-in/continue",
            username: "accounts.payable.regional.subsidiaries.team@example.com",
          }),
          item({
            id: "vi-wide",
            kind: "key",
            title: "K".repeat(80),
            keyName: "ACME_".concat("X".repeat(60)),
            keyHint: "9z8y",
          }),
          item({
            id: "vi-described",
            kind: "key",
            title: "Billing key",
            keyName: "BILLING_KEY",
            keyHint: "4w3x",
            description: "The restricted key the billing page uses to read invoices and refunds",
          }),
          ...Array.from({ length: 25 }, (_, n) =>
            item({
              id: `vi-${n}`,
              kind: "login",
              title: `Shared login ${n + 1}`,
              username: `user${n + 1}@example.com`,
            }),
          ),
        ],
      }),
    ),
  }),
  tags: ["long-text"],
};

const tab =
  (name: RegExp, shows: string): StoryObj["play"] =>
  async () => {
    const page = within(document.body);
    const views = await page.findByRole("tablist", {}, { timeout: 5000 });
    await userEvent.click(within(views).getByRole("tab", { name }));
    await page.findAllByText(shows, {}, { timeout: 5000 });
  };

/** The personal tab: only the person's own items. */
export const Personal: StoryObj = screen(PATH, { ...normal, play: tab(/^Personal/, "Billing details") });

/** The connections tab: 1Password connected, with its last sync. */
export const Connections: StoryObj = screen(PATH, { ...normal, play: tab(/^Connections/, "Sync now") });

/** The connections tab with a vault service whose sync broke. */
export const ConnectionFailed: StoryObj = screen(PATH, {
  prepare: vaultOf(
    overview({
      connections: [
        {
          id: "vc-1",
          kind: "onepassword",
          name: "1Password",
          scope: "team",
          ownerUserId: null,
          label: "Agents",
          config: { vaultName: "Agents" },
          access: access(),
          status: "error",
          errorCode: "too_many_items",
          itemCount: 0,
          syncedAt: STAMP,
          can: { edit: true },
        },
      ],
    }),
  ),
  play: tab(/^Connections/, "Sync now"),
});

const opens = async (name: string | RegExp) => {
  const page = within(document.body);
  const [button] = await page.findAllByRole("button", { name }, { timeout: 5000 });
  await userEvent.click(button as HTMLElement);
  const dialog = await page.findByRole("dialog", {}, { timeout: 5000 });
  await expect(dialog).toBeVisible();
};

/** An item's dialog: its fields, who sees it, which agents use it. */
export const ItemDialog: StoryObj = screen(PATH, {
  ...normal,
  play: async () => {
    await opens(/Acme mail/);
    const page = within(document.body);
    await page.findByDisplayValue("walter@example.com", {}, { timeout: 5000 });
    await page.findByText("Everyone in the workspace", {}, { timeout: 5000 });
  },
});

/** New item. */
export const NewItem: StoryObj = screen(PATH, { ...normal, play: () => opens("New item") });

/** New item, on a certificate: its file, its password, then the variable the file's name fills. */
export const NewCertificate: StoryObj = screen(PATH, {
  ...normal,
  play: async () => {
    await opens("New item");
    const page = within(document.body);
    await userEvent.click(page.getByRole("combobox", { name: "What do you want to save?" }));
    await userEvent.click(await page.findByRole("option", { name: /^Certificate/ }, { timeout: 5000 }));
    await page.findByText("Certificate file", {}, { timeout: 5000 });
  },
});

/** A saved certificate: its file by name, never its contents. */
export const CertificateDialog: StoryObj = screen(PATH, {
  ...normal,
  play: async () => {
    await opens(/Company certificate/);
    await within(document.body).findByText("acme.pfx", {}, { timeout: 5000 });
  },
});

const fromImport =
  (item: string): StoryObj["play"] =>
  async () => {
    const page = within(document.body);
    await userEvent.click(
      (await page.findAllByRole("button", { name: "More options" }, { timeout: 5000 }))[0] as HTMLElement,
    );
    const menu = await page.findByRole("menu", {}, { timeout: 5000 });
    await userEvent.click(within(menu).getByRole("menuitem", { name: item }));
    await expect(await page.findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  };

/** The page's ⋯ menu: import a browser's passwords or a .env file. */
export const ImportMenu: StoryObj = screen(PATH, {
  ...normal,
  play: async () => {
    const page = within(document.body);
    await userEvent.click(
      (await page.findAllByRole("button", { name: "More options" }, { timeout: 5000 }))[0] as HTMLElement,
    );
    await page.findByRole("menu", {}, { timeout: 5000 });
  },
});

/** Import passwords from a browser's export. */
export const ImportPasswords: StoryObj = screen(PATH, { ...normal, play: fromImport("Import passwords") });

/** Import keys from a .env file. */
export const ImportKeys: StoryObj = screen(PATH, { ...normal, play: fromImport("Import keys") });
