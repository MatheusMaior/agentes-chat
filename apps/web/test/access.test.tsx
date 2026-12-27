import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type AccessInput, type AccessTool, type ApiClient, ApiError } from "@agenteschat/client";
import {
  type AccessResource,
  asksAt,
  inputWithLevels,
  levelIn,
  levelOf,
  levelsOf,
  resourcesOf,
  toolsAt,
} from "@agenteschat/client/lib/access-levels";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import type { TFunction } from "i18next";
import { toolLabel } from "@/components/AccessLevels";
import { createI18n } from "@/i18n";
import { ADA_ID, ATLAS_ID, createFakeApi, type FakeState, ORG_ID, seedState } from "./fake-api";
import { fakeAccessTree } from "./fakes/access";
import { proceed, startAs } from "./new-agent-flow";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const conns = [
  {
    id: "conn-gh",
    connector: "github",
    label: "GitHub",
    accountLabel: "acme",
    authType: "oauth",
    serverUrl: null,
    createdAt: "",
    revokedAt: null,
  },
] as never;
const input = (over: Partial<AccessInput> = {}): AccessInput => ({
  all: false,
  connectors: {},
  scopes: [],
  tools: { allow: [], deny: [] },
  ...over,
});
const gh = (name: string) => ({ connectionId: "conn-gh", name });
const builtin = (scope: string) => ({ connectionId: null, scope });

describe("one level per connector and built-in area", () => {
  test("a tool reads without its connection's name, a connector's whose id has a hyphen too", () => {
    const i18n = createI18n("en");
    const t = i18n.t.bind(i18n) as TFunction;
    const words = (connector: string, name: string) =>
      toolLabel(
        t,
        { kind: "connector", connector, custom: false } as AccessResource,
        { name, label: "" } as AccessTool,
      );
    const bare = words("meta-ads", "list_campaigns");
    expect(words("meta-ads", "meta_ads_list_campaigns")).toBe(bare);
    expect(words("meta-ads", "meta_ads_2_list_campaigns")).toBe(bare);
    expect(words("telegram", "telegram_send_message")).toBe(words("telegram", "send_message"));
  });

  test("resources come from the tree: connectors first, then the built-in areas with the levels they offer", () => {
    const access = fakeAccessTree(input({ scopes: [builtin("context:read"), builtin("memory:write")] }), conns);
    const resources = resourcesOf(access);
    expect(resources.map((r) => [r.id, r.levels.join("/")])).toEqual([
      ["connector:conn-gh", "none/read/write"],
      ["area:context", "none/read/write"],
      ["area:drive", "none/write"],
      ["area:issues", "none/write"],
      ["area:calendar", "none/write"],
      ["area:skills", "none/read"],
    ]);
    const github = resources[0];
    if (!github) throw new Error("github");
    expect(github.readScopes).toEqual(["github:repo.read"]);
    // "Ler" gives the read tools; "Ler e escrever" everything, and merge still asks.
    expect(toolsAt(github, "read").map((t) => t.name)).toEqual(["github_list_pull_requests"]);
    expect(asksAt(github, "read")).toEqual([]);
    expect(asksAt(github, "write").map((t) => t.name)).toEqual(["github_merge_pull_request"]);
    // An agent that never asks: nothing it is given asks first.
    expect(asksAt(github, "write", "never")).toEqual([]);
    expect(asksAt(github, "write", "risky").map((t) => t.name)).toEqual(["github_merge_pull_request"]);
    expect(levelsOf(access)).toMatchObject({
      "connector:conn-gh": "none",
      "area:context": "write",
      "area:drive": "none",
    });
  });

  test("the level from the grants: read scopes = Ler, the connection = Ler e escrever, anything else = custom", () => {
    expect(
      levelIn(
        fakeAccessTree(input({ scopes: [{ connectionId: "conn-gh", scope: "github:repo.read" }] }), conns),
        "connector:conn-gh",
      ),
    ).toBe("read");
    expect(levelIn(fakeAccessTree(input({ connectors: { "conn-gh": true } }), conns), "connector:conn-gh")).toBe(
      "write",
    );
    // One tool on its own (older editors), or a denial: custom until someone picks a level.
    const one = fakeAccessTree(input({ tools: { allow: [gh("github_create_pull_request")], deny: [] } }), conns);
    expect(levelIn(one, "connector:conn-gh")).toBe("custom");
    const denied = fakeAccessTree(
      input({ connectors: { "conn-gh": true }, tools: { allow: [], deny: [gh("github_merge_pull_request")] } }),
      conns,
    );
    expect(levelIn(denied, "connector:conn-gh")).toBe("custom");
    // "All tools": every connector and area is Ler e escrever (or its top level).
    const all = fakeAccessTree(input({ all: true }), conns);
    expect(levelsOf(all)).toMatchObject({ "connector:conn-gh": "write", "area:drive": "write", "area:skills": "read" });
    expect(levelIn(undefined, "connector:conn-gh")).toBe("none");
  });

  test("setting a level replaces that resource's grants and keeps the rest", () => {
    const access = fakeAccessTree(
      input({
        scopes: [builtin("memory:write")],
        tools: { allow: [gh("github_create_pull_request")], deny: [gh("github_merge_pull_request")] },
      }),
      conns,
    );
    const raw = [{ connectionId: "gone", scope: "github:repo.read" }];
    const read = inputWithLevels(access, raw, { "connector:conn-gh": "read" });
    expect(read).toEqual({
      all: false,
      connectors: {},
      scopes: [builtin("memory:write"), { connectionId: "conn-gh", scope: "github:repo.read" }],
      tools: { allow: [], deny: [] },
    });
    const write = inputWithLevels(access, raw, { "connector:conn-gh": "write" });
    expect(write.connectors).toEqual({ "conn-gh": true });
    expect(write.scopes.filter((s) => s.connectionId === "conn-gh")).toEqual([]);
    const none = inputWithLevels(access, raw, { "connector:conn-gh": "none" });
    expect(none.tools).toEqual({ allow: [], deny: [] });
    // Built-in areas: their scopes.
    expect(inputWithLevels(access, [], { "area:drive": "write" }).scopes).toContainEqual(builtin("drive:write"));
    expect(inputWithLevels(access, [], {})).toEqual(inputWithLevels(access, [], { "area:unknown": "write" }));
  });

  test("lowering one resource under 'all tools' spells the others out, so nothing else changes", () => {
    const access = fakeAccessTree(
      input({ all: true, tools: { allow: [], deny: [gh("github_merge_pull_request")] } }),
      conns,
    );
    const put = inputWithLevels(access, [], { "area:drive": "none" });
    expect(put.all).toBe(false);
    expect(put.scopes.map((s) => s.scope).sort()).toEqual([
      "calendar:write",
      "context:read",
      "issues:write",
      "memory:write",
      "skills:read",
    ]);
    // GitHub had a denial (custom): kept tool by tool.
    expect(put.connectors).toEqual({});
    expect(put.tools.allow).toEqual([gh("github_list_pull_requests"), gh("github_create_pull_request")]);
    expect(put.tools.deny).toEqual([gh("github_merge_pull_request")]);
    const after = fakeAccessTree(put, conns);
    expect(levelsOf(after)).toMatchObject({
      "connector:conn-gh": "custom",
      "area:context": "write",
      "area:drive": "none",
      "area:skills": "read",
    });
    expect(levelOf(resourcesOf(after)[0] as never)).toBe("custom");
  });
});

describe("Configurações → Agentes e acesso: the agents, each with the apps it uses", () => {
  const path = `/org/${ORG_ID}/settings/access`;
  const goAccess = async (state = seedState(), { api = createFakeApi(state), search = "" } = {}) => {
    const app = await renderApp(`${path}${search}`, { api });
    await settle(8);
    return app;
  };
  /** The workspace's own servers beside its GitHub, given to no agent yet. */
  const connect = async (api: ApiClient, labels: string[]) => {
    const ids: string[] = [];
    for (const [i, label] of labels.entries()) {
      const made = await api.customConnectors.connect(ORG_ID, {
        serverUrl: `https://app-${i}.example.com/mcp`,
        label,
        apiKey: "key",
        returnTo: path,
        initialAgentIds: [],
      });
      if (made.status === "connected") ids.push(made.server.id);
    }
    return ids;
  };
  /** Each row, behind an open dialog too: the agent's name, what it does and the apps it uses. */
  const rows = () =>
    within(screen().getByRole("list", { name: "Agentes e acesso", hidden: true }))
      .getAllByRole("button", { hidden: true })
      .map((open) => [
        open.querySelector("b")?.textContent,
        open.querySelector("b + span")?.textContent,
        open.lastElementChild?.textContent,
      ]);
  const openAgent = async (name: RegExp) => {
    await click(within(screen().getByRole("list", { name: "Agentes e acesso" })).getByRole("button", { name }));
    await settle(6);
    return within(screen().getByRole("dialog", { name }));
  };
  const dialog = () => within(screen().getByRole("dialog"));
  const pick = async (app: string, level: string) => {
    await click(
      within(dialog().getByRole("radiogroup", { name: `Nível em ${app}` })).getByRole("radio", { name: level }),
    );
  };
  const levelNow = (app: string) =>
    within(dialog().getByRole("radiogroup", { name: `Nível em ${app}` }))
      .getAllByRole("radio")
      .find((r) => r.getAttribute("aria-checked") === "true")?.textContent;
  /** Who each save was for, and what the last one gave. */
  const saves = (state: FakeState) => state.calls.filter((c) => c.method === "access.set");
  const lastSaved = (state: FakeState) => saves(state).at(-1)?.args[2] as AccessInput;

  test("one line an agent: its name, what it does and the apps it uses, the ones past the second counted", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const [linear, notion, drive, desk] = await connect(api, ["Linear", "Notion", "Google Drive", "Support desk"]);
    const all = [linear, notion, drive, desk].map((id) => [id as string, true] as const);
    await api.access.set(ORG_ID, ATLAS_ID, input({ connectors: { "conn-gh": true, ...Object.fromEntries(all) } }));
    await goAccess(state, { api });
    expect(rows()).toEqual([
      ["Ada", "Dev", "Nenhum app ainda"],
      ["Atlas", "Ops", "Todos os 5 apps"],
    ]);
    // A level saved in the agent's dialog is the row's words too.
    await openAgent(/^Atlas/);
    await pick("Support desk", "Sem acesso");
    await settle(6);
    expect(rows()[1]).toEqual(["Atlas", "Ops", "GitHub, Linear e mais 2"]);
  });

  test("a click opens the agent at its address, closing goes back to the list and Back leaves the page", async () => {
    const app = await goAccess();
    const before = app.router.history.length;
    const ada = await openAgent(/^Ada/);
    expect(app.router.state.location.search).toEqual({ agent: ADA_ID });
    expect(ada.getByText("Dev")).toBeTruthy();
    expect(within(ada.getByRole("list", { name: "Aplicativos" })).getAllByRole("listitem")).toHaveLength(1);
    await click(ada.getByRole("button", { name: "Fechar" }));
    await settle(4);
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(app.router.state.location.search).toEqual({});
    expect(rows()).toHaveLength(2);
    // Its place in the history is the list's now: Back never opens the agent again.
    expect(app.router.history.length).toBe(before + 1);
    await act(async () => app.router.history.back());
    await settle(4);
    expect(screen().queryByRole("dialog")).toBeNull();
  });

  test("an address with an agent opens it; one that isn't there, or isn't the person's to manage, is the list alone", async () => {
    await goAccess(seedState(), { search: `?agent=${ATLAS_ID}` });
    expect(dialog().getByRole("heading", { name: "Atlas" })).toBeTruthy();
    cleanup();
    const state = seedState();
    const atlas = state.agents.find((a) => a.id === ATLAS_ID);
    if (atlas) atlas.canManage = false;
    await goAccess(state, { search: `?agent=${ATLAS_ID}` });
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(rows()).toEqual([["Ada", "Dev", "Nenhum app ainda"]]);
  });

  test("a level saves at once, and Desfazer on its toast takes back that one alone, the agent still open", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    await connect(api, ["Linear"]);
    await goAccess(state, { api });
    await openAgent(/^Ada/);
    await pick("GitHub", "Ler");
    await settle(6);
    expect(saves(state).map((c) => c.args[1])).toEqual([ADA_ID]);
    expect(lastSaved(state).scopes).toContainEqual({ connectionId: "conn-gh", scope: "github:repo.read" });
    expect(lastSaved(state).connectors["conn-gh"]).toBeUndefined();
    // The whole connection: what still asks a person is under it.
    await pick("GitHub", "Ler e escrever");
    await settle(6);
    expect(lastSaved(state).connectors["conn-gh"]).toBe(true);
    expect(dialog().getByText("Pede aprovação: Fazer merge de um PR").closest("[hidden]")).toBeNull();
    await pick("Linear", "Ler e escrever");
    await settle(6);
    const toast = screen().getByText("Ada agora lê e escreve em GitHub.").closest(".ac-toast") as HTMLElement;
    await click(within(toast).getByRole("button", { name: "Desfazer" }));
    await settle(6);
    expect([levelNow("GitHub"), levelNow("Linear")]).toEqual(["Ler", "Ler e escrever"]);
    // Atlas was never touched.
    expect(saves(state).every((c) => c.args[1] === ADA_ID)).toBe(true);
    expect(rows()[1]).toEqual(["Atlas", "Ops", "Nenhum app ainda"]);
  });

  test("an agent that never asks: no level says it asks for approval", async () => {
    const state = seedState();
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (!ada) throw new Error("ada");
    ada.approvalsLevel = "never";
    await goAccess(state);
    await openAgent(/^Ada/);
    await pick("GitHub", "Ler e escrever");
    await settle(6);
    expect(levelNow("GitHub")).toBe("Ler e escrever");
    expect(dialog().queryByText(/Pede aprovação/)).toBeNull();
  });

  test("levels picked one right after another are all saved", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    await connect(api, ["Linear", "Notion"]);
    await goAccess(state, { api });
    await openAgent(/^Ada/);
    await pick("GitHub", "Ler e escrever");
    await pick("Linear", "Ler e escrever");
    await pick("Notion", "Ler e escrever");
    // Each shows as picked, the last one from the next turn on (the pending saves are read on a timer).
    await settle(1);
    expect(["GitHub", "Linear", "Notion"].map(levelNow)).toEqual(Array(3).fill("Ler e escrever"));
    await settle(12);
    expect(["GitHub", "Linear", "Notion"].map(levelNow)).toEqual(Array(3).fill("Ler e escrever"));
    expect(rows()[0]).toEqual(["Ada", "Dev", "Todos os 3 apps"]);
  });

  test("a level that couldn't be saved says so and is back where it was", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    await goAccess(state, { api });
    await openAgent(/^Ada/);
    api.access.set = async () => {
      throw new ApiError(500, "internal", "boom");
    };
    await pick("GitHub", "Ler e escrever");
    await settle(6);
    expect(levelNow("GitHub")).toBe("Sem acesso");
    expect(document.querySelectorAll(".ac-toast")).toHaveLength(1);
    expect(screen().queryByRole("button", { name: "Desfazer" })).toBeNull();
  });

  test("the built-in tools fold at the end with how many are on, each at the levels it has", async () => {
    const state = seedState();
    await goAccess(state);
    const atlas = await openAgent(/^Atlas/);
    const fold = atlas.getByText("Ferramentas nativas").closest("details") as HTMLDetailsElement;
    const head = () => fold.querySelector("summary")?.textContent;
    expect([fold.open, head()]).toEqual([false, "Ferramentas nativas 2 de 5 ligados"]);
    await click(atlas.getByText("Ferramentas nativas"));
    await settle(2);
    expect(fold.open).toBe(true);
    const areas = within(atlas.getByRole("list", { name: "Nativos" })).getAllByRole("radiogroup");
    expect(areas.map((g) => g.getAttribute("aria-label"))).toEqual(
      ["Contexto e memória", "Drive", "Tarefas", "Agenda", "Skills"].map((area) => `Nível em ${area}`),
    );
    expect(levelNow("Skills")).toBe("Ler");
    await pick("Drive", "Ler e escrever");
    await settle(6);
    expect(saves(state).at(-1)?.args[1]).toBe(ATLAS_ID);
    expect(lastSaved(state).scopes).toContainEqual(builtin("drive:write"));
    expect(screen().getByText("Atlas em Drive: Ler e escrever")).toBeTruthy();
    expect(head()).toBe("Ferramentas nativas 3 de 5 ligados");
  });

  test("running code says what its level leaves an agent that thinks with a coding program, and nothing on a model's", async () => {
    const state = seedState();
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.brain = { kind: "claude_code", model: "Sonnet" };
    const api = createFakeApi(state);
    const get = api.access.get;
    api.access.get = async (...args) => {
      const tree = await get(...args);
      const run = { name: "run_code", label: "Rodar código", description: "", connectionId: null };
      const tools = [{ ...run, scope: "sandbox:run", state: "off" as const }];
      const area = { scope: "sandbox:run", label: "Rodar código", state: "off" as const, tools };
      return { ...tree, builtins: [...tree.builtins, area] } as typeof tree;
    };
    await goAccess(state, { api });
    const row = () =>
      dialog().getByRole("radiogroup", { name: "Nível em Rodar código", hidden: true }).closest("li")?.textContent;
    await openAgent(/^Ada/);
    expect(row()).toContain("age só pelas ferramentas do agentes.chat");
    await click(dialog().getByRole("button", { name: "Fechar" }));
    await settle(4);
    await openAgent(/^Atlas/);
    expect(row()).not.toContain("ferramentas do agentes.chat");
  });

  test("no app in the workspace yet: the agent opens on the way to one, its built-in tools at hand", async () => {
    const state = seedState();
    state.connections = [];
    await goAccess(state);
    expect(rows().map(([, , apps]) => apps)).toEqual(["Nenhum app ainda", "Nenhum app ainda"]);
    const ada = await openAgent(/^Ada/);
    expect(ada.getByText("Escolha o que cada agente pode usar")).toBeTruthy();
    expect(ada.getByRole("link", { name: "Adicionar app" })).toBeTruthy();
    expect(ada.getByRole("list", { name: "Nativos" })).toBeTruthy();
  });

  test("names, roles and servers as long as people write them stay whole, in the list and in the dialog", async () => {
    const state = seedState();
    const name = "Atlas Monteiro de Albuquerque Figueiredo";
    const role = "Operações de infraestrutura, implantações e plantão de fim de semana";
    const atlas = state.agents.find((a) => a.id === ATLAS_ID);
    if (atlas) Object.assign(atlas, { name, role });
    const api = createFakeApi(state);
    const servers = [
      "Base de conhecimento do atendimento a clientes corporativos",
      "Manuais de operação e do plantão da infraestrutura",
      "Google Drive",
      "Armazém de dados",
    ];
    const ids = await connect(api, servers);
    await api.access.set(
      ORG_ID,
      ATLAS_ID,
      input({ connectors: Object.fromEntries(["conn-gh", ...ids].slice(0, 4).map((id) => [id, true as const])) }),
    );
    await goAccess(state, { api });
    expect(rows()[1]).toEqual([name, role, `GitHub, ${servers[0]} e mais 2`]);
    const open = await openAgent(/^Atlas/);
    expect(open.getByText(role)).toBeTruthy();
    for (const server of servers) expect(open.getByRole("radiogroup", { name: `Nível em ${server}` })).toBeTruthy();
  });

  test("no agent yet: the way to the first", async () => {
    const state = seedState();
    state.agents = [];
    await goAccess(state);
    expect(screen().getByText("Dê a cada agente o acesso certo")).toBeTruthy();
    expect(within(screen().getByRole("main")).getByRole("button", { name: "Criar agente" })).toBeTruthy();
    expect(screen().queryByRole("list", { name: "Agentes e acesso" })).toBeNull();
  });

  test("members don't see it", async () => {
    const state = seedState();
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    await goAccess(state, { search: `?agent=${ADA_ID}` });
    expect(screen().queryByRole("list", { name: "Agentes e acesso" })).toBeNull();
    expect(screen().queryByRole("dialog")).toBeNull();
  });
});

describe("Criar agente → connector levels", () => {
  /** Opens "Criar agente" as QA (reads GitHub) and goes to "Aplicativos". */
  const toTools = async (state = seedState()) => {
    const api = createFakeApi(state);
    await renderApp(`/org/${ORG_ID}/agents/new`, { api });
    await settle(8);
    await startAs("QA");
    await proceed(2);
    return api;
  };
  const githubLevels = () =>
    within(screen().getByRole("list", { name: "Apps e níveis" })).getByRole("radiogroup", {
      name: "Nível em GitHub",
    });

  test("the levels chosen for the connectors survive creation (nothing written afterwards replaces them)", async () => {
    const state = seedState();
    const api = await toTools(state);
    const github = githubLevels();
    // QA starts reading GitHub.
    expect(within(github).getByRole("radio", { name: "Ler" }).getAttribute("aria-checked")).toBe("true");
    await click(within(github).getByRole("radio", { name: "Ler e escrever" }));
    await proceed(3);
    await click(screen().getByRole("button", { name: "Criar Iris" }));
    await settle(8);
    const created = state.calls.find((c) => c.method === "agents.create");
    expect(created).toBeTruthy();
    const puts = state.calls.filter((c) => c.method === "access.set");
    expect(puts).toHaveLength(1);
    const agentId = puts[0]?.args[1] as string;
    const put = puts[0]?.args[2] as AccessInput;
    expect(put.connectors).toEqual({ "conn-gh": true });
    // The built-in defaults of a new agent stay.
    expect(put.scopes).toContainEqual(builtin("memory:write"));
    // No other write to the grants after it.
    expect(state.calls.some((c) => c.method === "scopes.set")).toBe(false);
    const saved = await api.access.get(ORG_ID, agentId);
    expect(levelIn(saved, "connector:conn-gh")).toBe("write");
  });

  test("a connector left at Sem acesso isn't granted", async () => {
    const state = seedState();
    const api = await toTools(state);
    await click(within(githubLevels()).getByRole("radio", { name: "Sem acesso" }));
    await proceed(3);
    await click(screen().getByRole("button", { name: "Criar Iris" }));
    await settle(8);
    expect(state.calls.some((c) => c.method === "agents.create")).toBe(true);
    // The server gives a new agent every connected app, so "none" is written over it.
    const puts = state.calls.filter((c) => c.method === "access.set");
    expect(puts).toHaveLength(1);
    const agentId = puts[0]?.args[1] as string;
    const saved = await api.access.get(ORG_ID, agentId);
    expect(levelIn(saved, "connector:conn-gh")).toBe("none");
  });
});
