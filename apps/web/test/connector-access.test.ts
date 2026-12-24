import { describe, expect, test } from "bun:test";
import type { AccessInput, AgentAccess, Connection, CustomServer, ScopeGrant, ToolDecision } from "@agenteschat/client";
import {
  accessParts,
  catalogToolClass,
  inputFromAccess,
  inputWithLevels,
  inUse,
  type Level,
  levelIn,
  levelsOf,
  resourcesOf,
  saveLevelsUndoable,
  undoLevels,
} from "@agenteschat/client/lib/access-levels";
import { connectedIds, connectedItems } from "@agenteschat/client/lib/connected";
import { appsInUseText } from "@agenteschat/client/lib/connector-use";
import { exposedTools, humanize, toolsToReview } from "@agenteschat/client/lib/custom-tools";
import { connectorName } from "@agenteschat/client/lib/scopes";
import { createI18n } from "@/i18n";
import { CATALOG } from "./fake-api";
import { createFakeAccess } from "./fakes/access";

const server = (reviewedAt: string | null, accesses: (ToolDecision | null)[]): CustomServer => ({
  id: "s",
  serverUrl: "https://mcp.example.com",
  label: "Suporte",
  authType: "api_key",
  reviewedAt,
  createdAt: "2026-10-01T00:00:00Z",
  tools: accesses.map((access, i) => ({
    name: `tool_${i}`,
    description: "",
    readOnlyHint: i === 0 ? true : null,
    suggestedAccess: i === 1 ? "write" : null,
    access,
    label: "",
    firstSeenAt: "",
  })),
});

describe("what a custom server's tools do", () => {
  // Tools come in working at their level (ADR 0016 addendum of 2026-12-09): no save is waited for.
  test("every tool that is on is offered, whether or not anyone saved the levels; off is never offered", () => {
    expect(humanize("list_tickets")).toBe("List tickets");
    expect(exposedTools(server(null, ["read", "approval"])).map((t) => t.name)).toEqual(["tool_0", "tool_1"]);
    const s = server("2026-10-14", ["read", "off", "write"]);
    expect(exposedTools(s).map((t) => t.name)).toEqual(["tool_0", "tool_2"]);
    expect(toolsToReview(s)).toBe(0);
  });

  test("a row stored with no level (before tools came in with one) is neither offered nor counted as a tool", () => {
    const s = server(null, ["read", null]);
    expect(exposedTools(s).map((t) => t.name)).toEqual(["tool_0"]);
    expect(toolsToReview(s)).toBe(1);
  });
});

const conn = (id: string, connector: string): Connection => ({
  id,
  connector,
  label: connector,
  serverUrl: "",
  authType: "oauth",
  accountLabel: "acme",
  tokenExpiresAt: null,
  createdAt: "2026-10-02T00:00:00Z",
  revokedAt: null,
});

describe("Conectados: one row per connection, whatever its kind", () => {
  test("catalog connections and servers by address; a preset is known by its address", () => {
    const zapier = {
      ...server("2026-10-14", ["read", null]),
      id: "z",
      serverUrl: "https://oauth.zapier.example/mcp/",
      createdAt: "2026-10-03T00:00:00Z",
    };
    const fresh = { ...server(null, ["read", "approval"]), id: "n", createdAt: "2026-10-04T00:00:00Z" };
    const items = connectedItems([conn("c1", "github")], [server(null, [null]), zapier, fresh], CATALOG.connectors);
    // A server no one saved yet offers its tools as they came in; only rows with no level (from before) wait.
    expect(items.map((i) => [i.id, i.custom, i.def?.id ?? null, i.tools, i.pending, i.needsReview])).toEqual([
      ["s", true, null, 0, 1, true],
      ["c1", false, "github", 3, 0, false],
      ["z", true, "zapier", 1, 1, true],
      ["n", true, null, 2, 0, false],
    ]);
    expect(items[2]?.account).toBe("oauth.zapier.example");
    expect([...connectedIds(items)].sort()).toEqual(["github", "zapier"]);
  });
});

/** The access tree of an agent with GitHub (conn-gh) and a custom server (s1). */
const tree = (patch: (a: AgentAccess) => void = () => {}): AgentAccess => {
  const a: AgentAccess = {
    all: false,
    builtins: [
      {
        scope: "memory:write",
        label: "Lembrar",
        state: "granted",
        tools: [{ ...t("remember", "memory:write", null), state: "granted" }],
      },
      {
        scope: "",
        label: "Perguntar",
        state: "inherited",
        tools: [{ ...t("ask_user", "", null), state: "inherited" }],
      },
    ],
    connectors: [
      {
        connectionId: "conn-gh",
        connector: "github",
        label: "GitHub",
        custom: false,
        state: "off",
        scopes: [
          {
            scope: "github:repo.read",
            label: "Ler código",
            state: "off",
            tools: [t("github_get_file", "github:repo.read", "conn-gh", true)],
          },
          {
            scope: "github:pr.merge",
            label: "Merge",
            state: "off",
            tools: [t("github_merge", "github:pr.merge", "conn-gh")],
          },
        ],
      },
      {
        connectionId: "s1",
        connector: "custom:s1",
        label: "Suporte",
        custom: true,
        state: "off",
        scopes: [
          {
            scope: "custom:s1:read",
            label: "Leitura",
            state: "off",
            tools: [t("suporte_list", "custom:s1:read", "s1", true)],
          },
        ],
      },
    ],
  };
  patch(a);
  return a;
};
function t(name: string, scope: string, connectionId: string | null, readOnly = false) {
  return { name, label: name, description: "", readOnly, connectionId, scope, sensitive: false, state: "off" as const };
}

describe("one level per agent and connection", () => {
  test("the level comes from the tree: the connection whole = write; only reads = read", () => {
    expect(levelIn(tree(), "connector:conn-gh")).toBe("none");
    expect(levelIn(undefined, "connector:conn-gh")).toBe("none");
    const whole = tree((a) => {
      const gh = a.connectors[0];
      if (gh) {
        gh.state = "granted";
        for (const s of gh.scopes) for (const x of s.tools) x.state = "inherited";
      }
    });
    expect(levelIn(whole, "connector:conn-gh")).toBe("write");
    const reads = tree((a) => {
      const s = a.connectors[0]?.scopes[0];
      if (s) {
        s.state = "granted";
        for (const x of s.tools) x.state = "inherited";
      }
    });
    expect(levelIn(reads, "connector:conn-gh")).toBe("read");
    // A server with only read tools: "Ler" unless the whole connection is granted.
    const serverRead = tree((a) => {
      for (const x of a.connectors[1]?.scopes[0]?.tools ?? []) x.state = "inherited";
    });
    expect(levelIn(serverRead, "connector:s1")).toBe("read");
    const serverWhole = tree((a) => {
      const s1 = a.connectors[1];
      if (s1) s1.state = "granted";
      for (const x of s1?.scopes[0]?.tools ?? []) x.state = "inherited";
    });
    expect(levelIn(serverWhole, "connector:s1")).toBe("write");
  });

  test("read scopes: a catalog connector's *.read scopes, a custom server's own read scope", () => {
    const [github, server] = resourcesOf(tree());
    expect(github?.readScopes).toEqual(["github:repo.read"]);
    expect(server?.readScopes).toEqual(["custom:s1:read"]);
  });

  test("a connection with no read tool offers no 'Ler': it would save nothing and come back as 'Sem acesso'", () => {
    const onlyWrites = tree((a) => {
      const s1 = a.connectors[1];
      if (s1)
        s1.scopes = [
          { scope: "custom:s1:write", label: "", state: "off", tools: [t("exec", "custom:s1:write", "s1")] },
        ];
    });
    expect(resourcesOf(onlyWrites)[1]?.levels).toEqual(["none", "write"]);
    expect(resourcesOf(tree())[1]?.levels).toEqual(["none", "read", "write"]);
  });

  test("setting a level keeps every other grant (built-ins, other connections)", () => {
    const access = tree((a) => {
      const s1 = a.connectors[1];
      if (s1) s1.state = "granted";
      const merge = a.connectors[0]?.scopes[1]?.tools[0];
      if (merge) merge.state = "denied";
    });
    expect(inputFromAccess(access)).toEqual({
      all: false,
      connectors: { s1: true },
      scopes: [{ connectionId: null, scope: "memory:write" }],
      tools: { allow: [], deny: [{ connectionId: "conn-gh", name: "github_merge" }] },
    });
    const raw = [
      { connectionId: "gone", scope: "github:repo.read" },
      { connectionId: "s1", scope: "connector:*" },
    ];
    const read = inputWithLevels(access, raw, { "connector:conn-gh": "read" });
    expect(read.connectors).toEqual({ s1: true });
    expect(read.scopes).toEqual([
      { connectionId: null, scope: "memory:write" },
      { connectionId: "conn-gh", scope: "github:repo.read" },
    ]);
    // A level says it all: the connection's own denials go with it.
    expect(read.tools.deny).toEqual([]);
    const none = inputWithLevels(access, [], { "connector:s1": "none" });
    expect(none.connectors).toEqual({});
    expect(none.tools.deny).toEqual([{ connectionId: "conn-gh", name: "github_merge" }]);
    const write = inputWithLevels(access, [], { "connector:conn-gh": "write" });
    expect(write.connectors).toEqual({ s1: true, "conn-gh": true });
    expect(write.scopes.some((s) => s.connectionId === "conn-gh")).toBe(false);
  });

  test("a built-in scope without tools shows no level, and saving another level keeps its grant", () => {
    const access = tree((a) => {
      a.builtins.push({ scope: "desktop:use", label: "Use its desktop", state: "granted", tools: [] });
    });
    expect(resourcesOf(access).some((r) => r.area === "desktop")).toBe(false);
    expect(inputWithLevels(access, [], { "connector:conn-gh": "read" }).scopes).toContainEqual({
      connectionId: null,
      scope: "desktop:use",
    });
  });

  test("a level saved at once keeps how it was for Undo, tools picked one by one included", async () => {
    // GitHub tool by tool: merging on, reading files off ("Personalizado"), and everything else as it is.
    const access = tree((a) => {
      const merge = a.connectors[0]?.scopes[1]?.tools[0];
      if (merge) merge.state = "granted";
      const s1 = a.connectors[1];
      if (s1) s1.state = "granted";
    });
    expect(levelIn(access, "connector:conn-gh")).toBe("custom");
    const raw: ScopeGrant[] = [{ connectionId: "s1", scope: "connector:*" }];
    const sent: AccessInput[] = [];
    const api = {
      access: {
        get: async () => access,
        set: async (_org: string, _agent: string, body: AccessInput) => {
          sent.push(body);
          return access;
        },
      },
      scopes: { get: async () => raw },
    } as unknown as Parameters<typeof saveLevelsUndoable>[0];
    const { before } = await saveLevelsUndoable(api, "org", "agent", { "connector:conn-gh": "write" });
    expect(sent[0]?.connectors).toEqual({ s1: true, "conn-gh": true });
    // Undo puts back the one tool, not a level.
    expect(before.input).toEqual(inputFromAccess(access, raw));
    expect(before.input.connectors).toEqual({ s1: true });
    expect(before.input.tools.allow).toEqual([{ connectionId: "conn-gh", name: "github_merge" }]);
    expect(before.changed).toEqual(["connector:conn-gh"]);
  });

  test("our tools by scope: sensitive ones always ask, *.read only reads", () => {
    expect(catalogToolClass({ scope: "github:pr.merge", sensitive: true })).toBe("approval");
    expect(catalogToolClass({ scope: "github:repo.read", sensitive: false })).toBe("read");
    expect(catalogToolClass({ scope: "github:pr.write", sensitive: false })).toBe("write");
  });
});

/** Levels saved one after another over the tests' server, each with its own Undo. */
describe("Undo of a level saved at once", () => {
  const start = async (over: Partial<AccessInput> = {}) => {
    const access = createFakeAccess(
      async () => [conn("conn-gh", "github")],
      () => {},
    );
    const api = { access, scopes: { get: async () => [] } } as unknown as Parameters<typeof undoLevels>[0];
    const input: AccessInput = {
      all: false,
      connectors: {},
      scopes: [{ connectionId: null, scope: "memory:write" }],
      tools: { allow: [], deny: [] },
      ...over,
    };
    await access.set("org", "ada", input);
    return {
      input,
      save: async (id: string, level: Level) => (await saveLevelsUndoable(api, "org", "ada", { [id]: level })).before,
      undo: (before: Parameters<typeof undoLevels>[3]) => undoLevels(api, "org", "ada", before),
      now: () => access.get("org", "ada"),
    };
  };
  const GITHUB = "connector:conn-gh";

  test("only its own change goes back: a level saved after it stays, whichever is undone first", async () => {
    const { save, undo, now } = await start();
    const github = await save(GITHUB, "read");
    const drive = await save("area:drive", "write");
    expect(levelsOf(await undo(github))).toMatchObject({ [GITHUB]: "none", "area:drive": "write" });
    expect(levelsOf(await undo(drive))).toMatchObject({ [GITHUB]: "none", "area:drive": "none" });
    // What neither touched is as it was.
    expect((await now()).builtins.find((s) => s.scope === "memory:write")?.state).toBe("granted");
  });

  test("with nothing saved since, the grants come back exactly as they were, 'all tools' included", async () => {
    const { input, save, undo, now } = await start({ all: true });
    const drive = await save("area:drive", "none");
    expect((await now()).all).toBe(false);
    const back = await undo(drive);
    expect(back.all).toBe(true);
    expect(inputFromAccess(back)).toEqual(input);
  });

  test("tools picked one by one come back as they were, with another level saved in between", async () => {
    const merge = { connectionId: "conn-gh", name: "github_merge_pull_request" };
    const { save, undo } = await start({ tools: { allow: [merge], deny: [] } });
    const github = await save(GITHUB, "write");
    await save("area:issues", "write");
    const back = await undo(github);
    expect(levelsOf(back)).toMatchObject({ [GITHUB]: "custom", "area:issues": "write" });
    expect(inputFromAccess(back).tools.allow).toEqual([merge]);
    expect(inputFromAccess(back).connectors).toEqual({});
  });

  test("what 'all tools' gave comes back whole, but for what was denied, and later saves stay", async () => {
    const merge = { connectionId: "conn-gh", name: "github_merge_pull_request" };
    const { save, undo } = await start({ all: true, tools: { allow: [], deny: [merge] } });
    const github = await save(GITHUB, "none");
    await save("area:drive", "none");
    const back = await undo(github);
    expect(levelsOf(back)).toMatchObject({ [GITHUB]: "custom", "area:drive": "none", "area:issues": "write" });
    expect(inputFromAccess(back).connectors).toEqual({ "conn-gh": true });
    expect(inputFromAccess(back).tools.deny).toEqual([merge]);
  });
});

describe("an agent's apps on one line", () => {
  test("the team's apps, then the reader's own, then the built-in areas; in use is any level but Sem acesso", () => {
    const access = tree((a) => {
      const gh = a.connectors[0];
      // The reader's own GitHub, one tool of it on.
      if (gh) gh.ownerUserId = "ana";
      const merge = gh?.scopes[1]?.tools[0];
      if (merge) merge.state = "granted";
    });
    const { apps, builtins } = accessParts(access);
    expect(apps.map((r) => [r.id, r.personal])).toEqual([
      ["connector:s1", false],
      ["connector:conn-gh", true],
    ]);
    expect(builtins.map((r) => r.id)).toEqual(["area:context"]);
    expect(inUse(apps).map((r) => r.id)).toEqual(["connector:conn-gh"]);
    expect(inUse(builtins)).toHaveLength(1);
  });

  test("the names, those past three counted, every app by its number, or none yet", () => {
    const i18n = createI18n("pt-BR");
    const t = i18n.t.bind(i18n);
    const say = (names: string[], total = 9) => appsInUseText(t, names, total).replaceAll("\u00a0", " ");
    expect(say([])).toBe("Nenhum app ainda");
    expect(say(["GitHub"])).toBe("GitHub");
    // A fourth name takes the room "e mais 1" would.
    expect(say(["GitHub", "Linear", "Sentry", "Notion"])).toBe("GitHub, Linear, Sentry, Notion");
    expect(say(["GitHub", "Linear", "Sentry", "Notion", "Stripe"])).toBe("GitHub, Linear, Sentry e mais 2");
    // Every app, by its number only when the line couldn't name them.
    expect(say(["GitHub", "Linear"], 2)).toBe("GitHub, Linear");
    expect(say(["GitHub", "Linear", "Sentry", "Notion", "Stripe"], 5)).toBe("Todos os 5 apps");
  });

  test("a short name never breaks in two; one longer than a line may", () => {
    const i18n = createI18n("en");
    const t = i18n.t.bind(i18n);
    expect(appsInUseText(t, ["Google Drive"], 9)).toBe("Google\u00a0Drive");
    const long = "Servidor interno de relatórios financeiros";
    expect(appsInUseText(t, [long], 9)).toBe(long);
  });
});

describe("connector names", () => {
  test("the server sends the brand; what a variant is comes from the app's language", () => {
    const tOf = (lng: "en" | "pt-BR") => {
      const i18n = createI18n(lng);
      return i18n.t.bind(i18n);
    };
    const def = { id: "supabase-readonly", label: "Supabase" };
    expect(connectorName(tOf("pt-BR"), def)).toBe("Supabase (somente leitura)");
    expect(connectorName(tOf("en"), def)).toBe("Supabase (read-only)");
    // No translation: the brand as is.
    expect(connectorName(tOf("en"), { id: "stripe", label: "Stripe" })).toBe("Stripe");
  });
});
