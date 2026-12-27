import type { AccessInput, ApiClient, Connection, CustomServer } from "@agenteschat/client";
import { defaultDatabasePolicy } from "@agenteschat/client/lib/databases";
import { defaultPolicy } from "@agenteschat/client/lib/mail";
import { ADA_ID, fakeDatabasesOf, fakeMailOf, ORG_ID } from "../fake-api";
import { fakeAccessTree } from "./access";

const server = (id: string, label: string, serverUrl: string, tools: [string, "read" | "write" | "approval"][]) =>
  ({
    id,
    label,
    serverUrl,
    authType: "oauth",
    tools: tools.map(([name, access]) => ({ name, label: "", description: "", readOnlyHint: null, access })),
    reviewedAt: null,
    createdAt: "2026-10-01T12:00:00.000Z",
  }) as unknown as CustomServer;

const NORMAL = [
  server("srv-slack", "Slack", "https://mcp.slack.example/mcp", [
    ["list_channels", "read"],
    ["read_messages", "read"],
    ["send_message", "approval"],
    ["archive_channel", "approval"],
    ["delete_message", "approval"],
  ]),
  server("srv-linear", "Linear", "https://mcp.linear.app/mcp", [
    ["list_issues", "read"],
    ["create_issue", "write"],
  ]),
  server("srv-notion", "Notion", "https://mcp.notion.com/mcp", [
    ["search_pages", "read"],
    ["update_page", "write"],
  ]),
];

const NOUNS = ["invoice", "customer_subscription", "workspace_member_invitation", "report", "quarterly_forecast"];
const VERBS = ["send", "delete", "archive", "publish", "refund", "cancel", "transfer", "revoke"];
const LONG = [
  "Financial reporting and quarterly consolidation, Southern Europe",
  "customer-support-escalations-and-refunds-production.example.com",
  "X",
  "人事・労務管理システム",
  "Bartholomew Fitzgerald's personal notes",
];

/** Thirty apps, the first with forty actions that ask, names as long, short and unbreakable as people give them. */
const WORST = Array.from({ length: 30 }, (_, i) =>
  server(
    `srv-${i}`,
    LONG[i] ?? `Regional storefront ${i}`,
    i % 3 ? `https://app-${i}.example.com/mcp` : "https://mcp.stripe.com",
    i === 0
      ? [
          ["read_ledger", "read"],
          ...VERBS.flatMap((v) => NOUNS.map((n) => [`${v}_${n}`, "approval"] as [string, "approval"])),
        ]
      : i % 4 === 1
        ? [
            ["list_items", "read"],
            ["send_report", "approval"],
          ]
        : [
            ["list_items", "read"],
            ["create_item", "write"],
          ],
  ),
);

/**
 * What Ada uses, put on the fake server for her Apps tab: `normal` (four apps, a mailbox, a database, one action
 * approved for good), `worst` (thirty apps, forty actions that ask, long and unbreakable names) or `none` (the four
 * apps of `normal` connected to the workspace, none of them hers).
 */
export async function giveAdaApps(api: ApiClient, kind: "normal" | "worst" | "none") {
  const worst = kind === "worst";
  const servers = worst ? WORST : NORMAL;
  const connections: Connection[] = worst ? [] : await api.connectors.list(ORG_ID);
  let input: AccessInput = {
    all: false,
    connectors: Object.fromEntries(servers.filter((s) => s.id !== "srv-notion").map((s) => [s.id, true])),
    scopes: [
      ...["context:read", "memory:write", "drive:write", "issues:write", "skills:read"].map((scope) => ({
        connectionId: null,
        scope,
      })),
      { connectionId: "srv-notion", scope: "custom:srv-notion:read" },
      { connectionId: "conn-gh", scope: "github:repo.read" },
    ],
    tools: { allow: [], deny: [] },
  };
  const catalog = await api.connectors.catalog();
  api.connectors.catalog = async () => ({
    ...catalog,
    connectors: catalog.connectors.map((d) =>
      d.id === "slack" ? { ...d, kind: "remote_mcp" as const, iconUrl: "/brands/slack.svg" } : d,
    ),
  });
  const tree = () => fakeAccessTree(input, connections, servers);
  api.customConnectors.list = async () => structuredClone(servers);
  api.access.get = async () => tree();
  api.access.set = async (_org, _agent, next) => {
    input = structuredClone(next);
    return tree();
  };
  if (kind === "none") {
    input = { ...input, connectors: {}, scopes: input.scopes.filter((s) => s.connectionId === null) };
    return;
  }
  const rule = (connectionId: string, tool: string) => api.approvals.addRule(ORG_ID, ADA_ID, { connectionId, tool });
  if (worst) {
    for (const v of VERBS.slice(0, 3)) await rule("srv-0", `${v}_invoice`);
  } else await rule("srv-slack", "send_message");

  const address = worst
    ? "bartholomew.fitzgerald-montgomery@northwind-industries-holdings.example.com"
    : "ada@example.com";
  const mail = fakeMailOf.get(api);
  if (!mail) throw new Error("no mail fake");
  const me = (await api.account.me())?.user.id ?? null;
  mail.accounts = [
    {
      id: "mail-1",
      provider: "imap",
      via: "imap",
      address,
      label: address,
      offActions: [],
      askActions: [],
      aliases: [],
      defaultFrom: null,
      status: "active",
      lastError: null,
      preset: "icloud",
      createdAt: "2026-10-01T12:00:00.000Z",
      ownerUserId: me,
      agents: [],
    },
  ];
  mail.agentMail.set(
    ADA_ID,
    new Map([
      [
        "mail-1",
        { accountId: "mail-1", level: worst ? "read_write" : "read", canDelete: false, policy: defaultPolicy() },
      ],
    ]),
  );
  const databases = fakeDatabasesOf.get(api);
  if (!databases) throw new Error("no databases fake");
  const database = await databases.client.connect(ORG_ID, {
    label: worst ? "Production read replica for finance and quarterly reporting" : "Production",
    url: "postgres://reader:fake-password@db.example.com/app",
  });
  await databases.client.setAgent(ORG_ID, ADA_ID, database.id, {
    level: "read",
    policy: defaultDatabasePolicy(database),
  });
}
