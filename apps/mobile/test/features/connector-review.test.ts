import { describe, expect, test } from "bun:test";
import type { ConnectorDef, CustomServer, CustomTool, ToolAccess, ToolDecision } from "@agenteschat/client";
import { instructionsSave, instructionsView } from "@agenteschat/client/lib/custom-tools";
import { mailActionsChanged, mailActionsFrom, mailReviewTools } from "@agenteschat/client/lib/mail";
import { type ReviewTool, reviewDecisions, reviewToolsOf } from "@agenteschat/client/lib/tool-review";
import {
  catalogReviewTools,
  choicesOf,
  isNew,
  LEVEL_ORDER,
  levelCounts,
  type RowsView,
  reviewTarget,
  subjectsOf,
  toolRows,
} from "../../src/features/connectors/review";
import { translator } from "./fixtures";

const def = (id: string, over: Partial<ConnectorDef> = {}): ConnectorDef => ({
  id,
  label: id.charAt(0).toUpperCase() + id.slice(1),
  description: `${id} for Acme`,
  kind: "catalog",
  category: "dev",
  auth: ["oauth"],
  oauthConfigured: true,
  available: true,
  serverUrl: `https://mcp.${id}.example/mcp`,
  iconUrl: null,
  brandColor: null,
  scopes: [],
  tools: [],
  ...over,
});

/**
 * A tool as the backend lists it: at the level it came in with (ADR 0016 addendum of 2026-12-09), the verb's, or
 * approval when the judge only guessed it.
 */
const tool = (name: string, level: ToolAccess, over: Partial<CustomTool> = {}): CustomTool => ({
  name,
  description: "",
  readOnlyHint: null,
  suggestedAccess: level,
  access: level,
  level,
  suggestionSource: "verb",
  suggestionReason: null,
  sensitive: false,
  pending: false,
  off: false,
  subject: name.split("_").at(-1)?.replace(/s$/, ""),
  label: "",
  firstSeenAt: "2026-10-23T12:00:00.000Z",
  ...over,
});

const server = (tools: CustomTool[], over: Partial<CustomServer> = {}): CustomServer => ({
  id: "s-1",
  serverUrl: "https://mcp.acme.dev/mcp",
  label: "Suporte",
  authType: "api_key",
  tools,
  reviewedAt: null,
  createdAt: "2026-10-23T12:00:00.000Z",
  ...over,
});

/** One tool of the list, by its technical name. */
const named = (tools: ReviewTool[], name: string) => tools.find((x) => x.name === name) as ReviewTool;

const TOOLS = [
  tool("list_tickets", "read"),
  tool("create_ticket", "write"),
  // The judge guessed "write": a guess comes in asking for approval, "Nova" until a person picks its level.
  tool("close_ticket", "approval", {
    suggestedAccess: "write",
    suggestionSource: "judge",
    suggestionReason: "changes_undoable",
    pending: true,
  }),
  tool("delete_customer", "approval", { sensitive: true }),
];

describe("what the review shows", () => {
  test("a server by address: its own tools, whatever the catalog says; ours by scope; else wait for the list", () => {
    const s = server(TOOLS);
    expect(reviewTarget("s-1", null, [s], false)).toEqual({ kind: "server", server: s });
    // A vendor's server from the catalog (Sentry's) is a server too.
    const sentry = def("sentry", { kind: "remote_mcp", serverUrl: s.serverUrl });
    expect(reviewTarget("s-1", sentry, [s], false).kind).toBe("server");
    const github = def("github");
    expect(reviewTarget("c-github", github, [s], false)).toEqual({ kind: "catalog", def: github });
    // Just connected: the servers' list is still catching up.
    expect(reviewTarget("s-2", null, [s], true).kind).toBe("loading");
    expect(reviewTarget("s-2", sentry, undefined, false).kind).toBe("loading");
    expect(reviewTarget("s-2", null, [s], false).kind).toBe("none");
  });

  test("our catalog tools, read-only: sensitive ones ask, `.read` scopes only read, the rest change things", async () => {
    const t = await translator("pt-BR");
    const github = def("github", {
      tools: [
        { name: "github_list_issues", scope: "github:issues.read", sensitive: false },
        { name: "github_create_issue", scope: "github:issues.write", sensitive: false },
        { name: "github_merge_pull_request", scope: "github:pulls.write", sensitive: true },
      ],
    });
    const tools = catalogReviewTools(t, github);
    expect(tools.map((x) => [x.name, x.level, x.pending])).toEqual([
      ["github_list_issues", "read", false],
      ["github_create_issue", "write", false],
      ["github_merge_pull_request", "approval", false],
    ]);
    // Readable names in the person's language (the service's prefix dropped), grouped by what they're about.
    expect(tools[0]?.label).toBe("Listar issues");
    expect(tools[0]?.subject).toBe("issue");
    expect(choicesOf(named(tools, "github_merge_pull_request"))).toEqual(["approval", "off"]);
  });
});

describe("deciding", () => {
  test("the web's choices: four levels, sensitive tools only ask or are off", async () => {
    const t = await translator("pt-BR");
    const tools = reviewToolsOf(t, server(TOOLS));
    expect(choicesOf(named(tools, "list_tickets"))).toEqual(["read", "write", "approval", "off"]);
    expect(choicesOf(named(tools, "delete_customer"))).toEqual(["approval", "off"]);
    expect(t("toolReview.short.approval")).toBe("Aprovação");
  });

  test("a tool whose level was a guess is “Nova” until a person picks a level here, even the one it has", async () => {
    const t = await translator("pt-BR");
    const tools = reviewToolsOf(t, server(TOOLS));
    const close = named(tools, "close_ticket");
    expect(tools.filter((x) => isNew(x, new Set())).map((x) => x.name)).toEqual(["close_ticket"]);
    // It works meanwhile, asking.
    expect(close.level).toBe("approval");
    expect(isNew(close, new Set(["close_ticket"]))).toBe(false);
    expect(isNew(named(tools, "list_tickets"), new Set())).toBe(false);
    expect(t("toolReview.new")).toBe("Nova");
    const en = await translator("en");
    expect(en("toolReview.new")).toBe("New");
  });

  test("a pick saves that tool alone, as a person's decision: a “Nova” one settles with it", async () => {
    const t = await translator("pt-BR");
    const tools = reviewToolsOf(t, server(TOOLS));
    const close = named(tools, "close_ticket");
    expect(reviewDecisions([close], { close_ticket: "approval" }, new Set(["close_ticket"]))).toEqual([
      { name: "close_ticket", access: "approval", label: close.savedLabel, confirmed: true },
    ]);
    // Nobody picked them: each stays at its level, and none becomes someone's decision.
    expect(reviewDecisions(tools, {}, new Set()).map((d) => [d.name, d.access, d.confirmed])).toEqual([
      ["list_tickets", "read", false],
      ["create_ticket", "write", false],
      ["close_ticket", "approval", false],
      ["delete_customer", "approval", false],
    ]);
  });
});

describe("the one list", () => {
  test("by subject, every tool in its own (a “Nova” one too), searchable by the readable or the technical name", async () => {
    const t = await translator("pt-BR");
    const tools = reviewToolsOf(t, server(TOOLS));
    const groups = subjectsOf(t, tools, "");
    expect(groups.map((g) => [g.label, g.tools.map((x) => x.name)])).toEqual([
      ["Chamados", ["list_tickets", "create_ticket", "close_ticket"]],
      ["Clientes", ["delete_customer"]],
    ]);
    // The readable name ("Listar chamados"), else the technical one (then shown under it).
    expect(subjectsOf(t, tools, "listar").flatMap((g) => g.hits.map((h) => [h.tool.name, h.tech]))).toEqual([
      ["list_tickets", false],
    ]);
    expect(subjectsOf(t, tools, "delete_cus").flatMap((g) => g.hits.map((h) => [h.tool.name, h.tech]))).toEqual([
      ["delete_customer", true],
    ]);
    expect(subjectsOf(t, tools, "nada disso")).toEqual([]);
  });

  test("the filter: all, then each level some tool is at, in the order they let an agent do more, off last", async () => {
    const t = await translator("pt-BR");
    const tools = reviewToolsOf(t, server(TOOLS));
    expect(LEVEL_ORDER).toEqual(["read", "write", "approval", "off"]);
    const counts = (levelOf: (x: ReviewTool) => ToolDecision) =>
      levelCounts(tools, levelOf).map((x) => [x.level, x.count]);
    expect(counts((x) => x.level)).toEqual([
      ["read", 1],
      ["write", 1],
      ["approval", 2],
    ]);
    // A level no tool is at has no segment; one turned off brings "Desligada".
    expect(counts((x) => (x.name === "list_tickets" ? "off" : x.level))).toEqual([
      ["write", 1],
      ["approval", 2],
      ["off", 1],
    ]);
    expect(t("mobile.connectors.review.all")).toBe("Todas");
    expect(t("mobile.connectors.review.newHelp")).toBe("As novas pedem aprovação até você escolher.");
  });

  test("the rows: the filter's level and the search's hits, a subject's together; one changed under a filter stays", async () => {
    const t = await translator("pt-BR");
    const tools = reviewToolsOf(t, server(TOOLS));
    const names = (view: RowsView) => toolRows(t, tools, view).map((r) => r.tool.name);
    const all: RowsView = { query: "", filter: "all", levelOf: (x) => x.level, stay: new Set() };
    expect(names(all)).toEqual(["list_tickets", "create_ticket", "close_ticket", "delete_customer"]);
    expect(names({ ...all, filter: "approval" })).toEqual(["close_ticket", "delete_customer"]);
    // Moved to "Muda" while "Aprovação" is filtered: it stays under the finger until the filter changes.
    const moved = (x: ReviewTool): ToolDecision => (x.name === "close_ticket" ? "write" : x.level);
    expect(names({ ...all, filter: "approval", levelOf: moved })).toEqual(["delete_customer"]);
    expect(names({ ...all, filter: "approval", levelOf: moved, stay: new Set(["close_ticket"]) })).toEqual([
      "close_ticket",
      "delete_customer",
    ]);
    // The search and the filter together; a hit by the technical name says so.
    expect(toolRows(t, tools, { ...all, query: "delete_cus" }).map((r) => [r.tool.name, r.tech])).toEqual([
      ["delete_customer", true],
    ]);
    expect(names({ ...all, query: "listar", filter: "approval" })).toEqual([]);
  });
});

describe("a mailbox's tools", () => {
  test("as the web reviews them: each choice saves the mailbox's off and asking actions, nothing changed saves nothing", async () => {
    const t = await translator("pt-BR");
    const account = { offActions: [], askActions: [] };
    const tools = mailReviewTools(t, account);
    expect(tools.find((x) => x.name === "send")?.levels).toEqual(["approval", "off"]);
    expect(subjectsOf(t, tools, "").map((g) => g.tools.length)).toEqual([8, 1]);
    // Picks only change the list until Continuar (a mailbox's actions save together).
    let levels: Record<string, ToolDecision> = {};
    expect(mailActionsChanged(account, mailActionsFrom(tools, levels))).toBe(false);
    levels = { ...levels, delete: "off", organize: "approval" };
    const chosen = mailActionsFrom(tools, levels);
    expect(chosen).toEqual({ offActions: ["delete"], askActions: ["organize"] });
    expect(mailActionsChanged(account, chosen)).toBe(true);
    // Opened again, the mailbox's choices are where the review starts.
    const saved = mailReviewTools(t, chosen);
    expect([named(saved, "delete").level, named(saved, "organize").level]).toEqual(["off", "approval"]);
    expect(mailActionsChanged(chosen, mailActionsFrom(saved, {}))).toBe(false);
  });
});

describe("a server's own instructions under its tools", () => {
  const said = "Call get_ticket before close_ticket.\nAsk the person before delete_customer.";
  const withText = server(TOOLS, { instructions: { text: said, cut: false, maxChars: 4000 }, useInstructions: true });

  test("on, its size as agents read it; off, faded and said so; cut at the limit, said so", async () => {
    const t = await translator("pt-BR");
    expect(instructionsView(t, "pt-BR", withText, true)).toEqual({
      kind: "shown",
      title: "Instruções do servidor",
      hint: "Os agentes que usam estas ferramentas recebem este texto depois das próprias instruções.",
      status: `${said.length} de 4.000 caracteres`,
      text: said,
      faded: false,
    });
    expect(instructionsView(t, "pt-BR", withText, false)).toMatchObject({
      status: "Os agentes não recebem este texto.",
      text: said,
      faded: true,
    });
    const cut = server(TOOLS, { instructions: { text: "x".repeat(4000), cut: true, maxChars: 4000 } });
    expect(instructionsView(t, "pt-BR", cut, true)).toMatchObject({ status: "Cortado em 4.000 caracteres" });
    const en = await translator("en");
    expect(instructionsView(en, "en", cut, true)).toMatchObject({
      title: "Server instructions",
      status: "Cut at 4,000 characters",
    });
  });

  test("a server that sends none: one line and no switch; an older server that doesn't say: nothing", async () => {
    const t = await translator("pt-BR");
    expect(instructionsView(t, "pt-BR", server(TOOLS, { instructions: null }), true)).toEqual({
      kind: "none",
      title: "Instruções do servidor",
      status: "O servidor não manda instruções.",
    });
    expect(instructionsView(t, "pt-BR", server(TOOLS), true)).toEqual({ kind: "hidden" });
  });

  test("Continuar saves the switch only where it shows, and only once the person moved it", () => {
    expect(instructionsSave(withText, false, true)).toEqual({ useInstructions: false });
    expect(instructionsSave(withText, true, false)).toEqual({ useInstructions: true });
    // Not moved: left out, so another device's choice stays.
    expect(instructionsSave(withText, true, true)).toEqual({});
    expect(instructionsSave(server(TOOLS, { instructions: null }), false, true)).toEqual({});
    expect(instructionsSave(server(TOOLS), false, true)).toEqual({});
  });

  test("a service through Composio has no `initialize`: nothing to show", async () => {
    const t = await translator("pt-BR");
    expect(instructionsView(t, "pt-BR", server(TOOLS, { instructions: null, via: "composio" }), true)).toEqual({
      kind: "hidden",
    });
  });
});
