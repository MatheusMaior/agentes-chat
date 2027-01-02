import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Agent } from "../src/agents";
import { ModelBrain, opencodeAgentSession } from "../src/brains/model";
import {
  CORVUS_CONFERENCE_PROOF_SQL_RE,
  corvusCodexSlots,
  corvusEmptyReasoningNudge,
  corvusEmptyReplyRetries,
  corvusFinalWrapUpNudge,
  corvusFinalWrapUpTriggerTurn,
  corvusIsPriorityRoutineName,
  corvusLearnDelayMs,
  corvusMemoryBudgetChars,
  corvusSteeringCutoffTurns,
  corvusTurnWrapUpCap,
  corvusWrapUpNudge,
  corvusRoutineSkillCreationEnabled,
  corvusSkillCreatePerRun,
  corvusSkipScheduledRoutine,
  corvusWebSearchFallbackEnabled,
  normalizeCorvusToolInput,
} from "../src/corvus";
import type { ModelGateway } from "../src/gateway";
import { createWebToolSource, parseBingRss } from "../src/web-tools";

const tempDirs: string[] = [];
const savedEnv = new Map<string, string | undefined>();

function setEnv(key: string, value: string | undefined) {
  if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

afterEach(() => {
  for (const [k, v] of savedEnv) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  savedEnv.clear();
  for (const d of tempDirs.splice(0)) {
    rmSync(d, { recursive: true, force: true });
  }
});

describe("normalizeCorvusToolInput", () => {
  const RUN_CODE_SCHEMA = {
    type: "object",
    properties: {
      language: { type: "string", enum: ["python", "node", "bash"] },
      code: { type: "string" },
    },
    required: ["language", "code"],
  };

  test("recovers run_code when bash, python, or node snippet is placed in language with empty code", () => {
    expect(normalizeCorvusToolInput("run_code", RUN_CODE_SCHEMA, { language: "ls -la /tmp | head -n 5" })).toEqual({
      language: "bash",
      code: "ls -la /tmp | head -n 5",
    });
    expect(
      normalizeCorvusToolInput("run_code", RUN_CODE_SCHEMA, {
        language: "import json\nprint(json.dumps({'ok': True}))",
        code: "   ",
      }),
    ).toEqual({
      language: "python",
      code: "import json\nprint(json.dumps({'ok': True}))",
    });
    expect(
      normalizeCorvusToolInput("run_code", RUN_CODE_SCHEMA, {
        language: "const total = 42;\nconsole.log(total);",
      }),
    ).toEqual({
      language: "node",
      code: "const total = 42;\nconsole.log(total);",
    });
  });

  test("preserves valid run_code calls and single-word unsupported language names so schema validation rejects them", () => {
    const valid = { language: "python", code: "print(1)" };
    expect(normalizeCorvusToolInput("run_code", RUN_CODE_SCHEMA, valid)).toBe(valid);

    const invalidLang = { language: "ruby" };
    expect(normalizeCorvusToolInput("run_code", RUN_CODE_SCHEMA, invalidLang)).toBe(invalidLang);
  });

  test("maps ERP, issue, memory, agent, and WhatsApp connector parameter aliases only when schema matches", () => {
    const erpSchema = { properties: { busca: { type: "string" } } };
    expect(normalizeCorvusToolInput("erp_fiscal_tabelas_do_banco", erpSchema, { filtro: "notas_fiscais" })).toEqual({
      busca: "notas_fiscais",
    });

    const listIssuesSchema = { properties: { query: { type: "string" }, issue: { type: "string" } } };
    expect(normalizeCorvusToolInput("list_issues", listIssuesSchema, { search: "boleto" })).toEqual({
      query: "boleto",
    });
    expect(normalizeCorvusToolInput("list_issues", listIssuesSchema, { number: 142 })).toEqual({
      issue: "142",
    });

    const waSchema = { properties: { apelido: { type: "string" } } };
    expect(normalizeCorvusToolInput("atendimento_ver_conversa", waSchema, { pessoa: "Carol" })).toEqual({
      apelido: "Carol",
    });

    const readConvSchema = {
      properties: {
        message: { type: "string" },
        channel: { type: "string" },
        thread_id: { type: "string" },
      },
    };
    const uuid = "01a2d3bc-686d-71eb-91bb-f6c252cf993e";
    expect(normalizeCorvusToolInput("read_conversation", readConvSchema, { channel_id: uuid })).toEqual({
      thread_id: uuid,
    });
    expect(normalizeCorvusToolInput("read_conversation", readConvSchema, { channel_id: "fabrica-de-bots" })).toEqual({
      channel: "fabrica-de-bots",
    });
    // Preserves already-valid call untouched
    const validReadConv = { channel: "factory", limit: 10 };
    expect(normalizeCorvusToolInput("read_conversation", readConvSchema, validReadConv)).toBe(validReadConv);

    expect(
      normalizeCorvusToolInput("erp_gerente_ver_funcao", { properties: { nome: { type: "string" } } }, { funcao: "baixarTitulo" }),
    ).toEqual({ nome: "baixarTitulo" });
    expect(
      normalizeCorvusToolInput("erp_gerente_ver_tabela", { properties: { nome: { type: "string" } } }, { tabela: "bot_acoes" }),
    ).toEqual({ nome: "bot_acoes" });
    expect(
      normalizeCorvusToolInput("erp_gerente_buscar", { properties: { busca: { type: "string" } } }, { consulta: "ponto" }),
    ).toEqual({ busca: "ponto" });
    expect(
      normalizeCorvusToolInput(
        "comment_issue",
        { properties: { issue: { type: "string" }, text: { type: "string" } } },
        { issue: 1787, body: "Conferido" },
      ),
    ).toEqual({ issue: "1787", text: "Conferido" });
    expect(
      normalizeCorvusToolInput(
        "create_issue",
        { properties: { title: { type: "string" }, criteria: { type: "array" } } },
        { title: "Teste", acceptance_criteria: ["Critério 1"] },
      ),
    ).toEqual({ title: "Teste", criteria: ["Critério 1"] });
    expect(
      normalizeCorvusToolInput("expand", { properties: { item_id: { type: "string" } } }, { message: "msg-123" }),
    ).toEqual({ item_id: "msg-123" });
  });
});

describe("corvusSkipScheduledRoutine & corvusCodexSlots", () => {
  test("skips scheduled routines only when precheck/version files are fresh and clean", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "corvus-precheck-"));
    tempDirs.push(dir);
    const versionFile = path.join(dir, "version.json");
    const precheckFile = path.join(dir, "precheck.json");
    const now = Date.parse("2026-12-18T15:00:00Z");

    writeFileSync(
      versionFile,
      JSON.stringify({
        verificado_em: "2026-12-18T14:40:00Z",
        atrasado: false,
        erro: null,
        no_ar: "0.1.31",
        mais_nova: "0.1.31",
      }),
    );
    writeFileSync(
      precheckFile,
      JSON.stringify({
        notas_pendentes: { verificado_em: "2026-12-18T14:50:00Z", clean: true, erro: null },
        estoque_critico: { verificado_em: "2026-12-18T14:50:00Z", clean: false, erro: null },
      }),
    );

    setEnv("CORVUS_VERSION_ROUTINE_ID", "rotina-versao");
    setEnv("CORVUS_VERSION_STATE_FILE", versionFile);
    setEnv("CORVUS_PRECHECK_FILE", precheckFile);
    setEnv(
      "CORVUS_PRECHECK_ROUTINES_JSON",
      JSON.stringify({
        "rotina-notas": { key: "notas_pendentes", reason: "corvus_notas_clean", maxLagMs: 20 * 60_000 },
        "rotina-estoque": ["estoque_critico", "corvus_estoque_clean", 20 * 60_000],
      }),
    );

    expect(corvusSkipScheduledRoutine("rotina-versao", "schedule", now)).toBe("corvus_version_current");
    expect(corvusSkipScheduledRoutine("rotina-versao", "manual", now)).toBeNull();
    expect(corvusSkipScheduledRoutine("rotina-notas", "schedule", now)).toBe("corvus_notas_clean");
    // Stale (> 20 min) does not skip
    expect(corvusSkipScheduledRoutine("rotina-notas", "schedule", now + 25 * 60_000)).toBeNull();
    // Dirty (`clean: false`) does not skip
    expect(corvusSkipScheduledRoutine("rotina-estoque", "schedule", now)).toBeNull();
  });

  test("corvusCodexSlots caps Codex accounts at 5 for person-waiting turns and 3 for background work", () => {
    expect(corvusCodexSlots("codex", "acc-1", true)).toEqual({ key: "acc-1", cap: 5 });
    expect(corvusCodexSlots("codex", "acc-1", false)).toEqual({ key: "acc-1", cap: 3 });
    expect(corvusCodexSlots("claude_code", "acc-1", true)).toBeUndefined();
    expect(corvusCodexSlots("codex", undefined, true)).toBeUndefined();
  });

  test("routine skill creation, per-run limit and web search fallback flags follow CORVUS_ERP_FORK and explicit overrides", () => {
    setEnv("CORVUS_ERP_FORK", undefined);
    setEnv("CORVUS_ROUTINE_CREATE_SKILL", undefined);
    setEnv("CORVUS_WEB_SEARCH_FALLBACK", undefined);
    expect(corvusRoutineSkillCreationEnabled()).toBe(false);
    expect(corvusSkillCreatePerRun(true)).toBe(2);
    expect(corvusWebSearchFallbackEnabled()).toBe(false);

    setEnv("CORVUS_ERP_FORK", "1");
    expect(corvusRoutineSkillCreationEnabled()).toBe(true);
    expect(corvusSkillCreatePerRun(true)).toBe(4);
    expect(corvusSkillCreatePerRun(false)).toBe(2);
    expect(corvusWebSearchFallbackEnabled()).toBe(true);

    setEnv("CORVUS_ROUTINE_CREATE_SKILL", "0");
    setEnv("CORVUS_WEB_SEARCH_FALLBACK", "0");
    expect(corvusRoutineSkillCreationEnabled()).toBe(false);
    expect(corvusSkillCreatePerRun(true)).toBe(2);
    expect(corvusWebSearchFallbackEnabled()).toBe(false);
  });
});

describe("parseBingRss & web_search RSS fallback", () => {
  const SAMPLE_RSS = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0">
  <channel>
    <title>Bing: cloudflare workers changelog</title>
    <link>http://www.bing.com:80/search?q=cloudflare+workers+changelog</link>
    <description>Resultados da pesquisa</description>
    <item>
      <title><![CDATA[Workers &amp; <b>Changelog</b>]]></title>
      <link>https://developers.cloudflare.com/workers/platform/changelog/?a=1&amp;b=2</link>
      <description><![CDATA[New <b>runtime</b> notes; mentions verify you are human Turnstile docs.]]></description>
    </item>
    <item>
      <title>Internal Bing link</title>
      <link>https://www.bing.com/s/internal?x=1</link>
      <description>Should be ignored.</description>
    </item>
    <item>
      <title>Bun Releases</title>
      <link>https://github.com/oven-sh/bun/releases</link>
      <description>Latest Bun release &amp; breaking changes.</description>
    </item>
  </channel>
</rss>`;

  test("extracts item entries while ignoring channel header, filtering internal links and decoding entities", () => {
    expect(parseBingRss(SAMPLE_RSS)).toEqual([
      {
        title: "Workers & Changelog",
        url: "https://developers.cloudflare.com/workers/platform/changelog/?a=1&b=2",
        snippet: "New runtime notes; mentions verify you are human Turnstile docs.",
      },
      {
        title: "Bun Releases",
        url: "https://github.com/oven-sh/bun/releases",
        snippet: "Latest Bun release & breaking changes.",
      },
    ]);
  });

  test("falls back to bing-rss on DuckDuckGo bot check only when CORVUS_ERP_FORK or CORVUS_WEB_SEARCH_FALLBACK is enabled", async () => {
    const requestedUrls: string[] = [];
    const fakeFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("html.duckduckgo.com")) {
        return new Response("<html>verify you are human captcha</html>", { status: 202 });
      }
      if (url.includes("www.bing.com/search")) {
        return new Response(SAMPLE_RSS, { status: 200, headers: { "content-type": "application/rss+xml" } });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const ctx = {
      orgId: "01950000-0000-7000-8000-000000000001",
      agentId: "01950000-0000-7000-8000-0000000000a1",
      runId: "01950000-0000-7000-8000-0000000000b1",
      channelId: "01950000-0000-7000-8000-0000000000c1",
      threadRootId: "01950000-0000-7000-8000-0000000000d1",
      triggerMessageId: "01950000-0000-7000-8000-0000000000e1",
    };

    // Flag off: preserves upstream behavior and never hits Bing.
    setEnv("CORVUS_ERP_FORK", undefined);
    setEnv("CORVUS_WEB_SEARCH_FALLBACK", undefined);
    const upstreamTools = await createWebToolSource({ fetch: fakeFetch }).tools(ctx as never);
    const upstreamSearch = upstreamTools.find((t) => t.name === "web_search");
    const upstreamOut = await upstreamSearch?.execute({ query: "cloudflare workers changelog" }, ctx as never);
    expect(upstreamOut?.data).toMatchObject({ provider: null });
    expect(requestedUrls.some((u) => u.includes("bing.com"))).toBe(false);

    // Flag on: falls back to bing-rss and parses real items despite "verify you are human" inside an item snippet.
    requestedUrls.length = 0;
    setEnv("CORVUS_ERP_FORK", "1");
    const corvusTools = await createWebToolSource({ fetch: fakeFetch }).tools(ctx as never);
    const corvusSearch = corvusTools.find((t) => t.name === "web_search");
    const corvusOut = await corvusSearch?.execute({ query: "cloudflare workers changelog" }, ctx as never);
    expect(corvusOut?.data).toMatchObject({
      provider: "bing-rss",
      results: 2,
      urls: [
        "https://developers.cloudflare.com/workers/platform/changelog/?a=1&b=2",
        "https://github.com/oven-sh/bun/releases",
      ],
    });
    expect(corvusOut?.content).toContain("Workers & Changelog");
    expect(requestedUrls.some((u) => u.includes("html.duckduckgo.com"))).toBe(true);
    expect(requestedUrls.some((u) => u.includes("www.bing.com/search"))).toBe(true);
  });
});

describe("ModelBrain custom endpoint KV-cache session affinity", () => {
  test("pins custom: models to deterministic agent-scoped UUIDv5 session across threads while keeping catalog models per-thread", async () => {
    const capturedSessions: (string | undefined)[] = [];
    const fakeGateway = {
      stream: async (req: { session?: string }) => {
        capturedSessions.push(req.session);
        return {
          text: "ok",
          content: [{ type: "text" as const, text: "ok" }],
          stopReason: "end_turn" as const,
          model: req ? "deepseek-v4.1-flash" : "",
          usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 },
          costNanoUsd: 0,
        };
      },
    } as unknown as ModelGateway;

    const makeAgent = (model: string) =>
      ({
        id: "01950000-0000-7000-8000-0000000000a1",
        model,
        contextTokens: null,
      }) as unknown as Agent;

    const turnInput = {
      orgId: "01950000-0000-7000-8000-000000000001",
      agentId: "01950000-0000-7000-8000-0000000000a1",
      runId: "01950000-0000-7000-8000-0000000000b1",
      tools: [],
      messages: [],
      trigger: "oi",
    };

    const customBrainA = new ModelBrain({
      gateway: fakeGateway,
      agent: makeAgent("custom:cred1:deepseek-v4.1-flash"),
      session: "thread-session-1",
      conversation: () => ({ system: [{ text: "Agent rules" }], messages: [{ role: "user", content: "hi" }] }),
    });
    const customBrainB = new ModelBrain({
      gateway: fakeGateway,
      agent: makeAgent("custom:cred1:deepseek-v4.1-flash"),
      session: "thread-session-2",
      conversation: () => ({ system: [{ text: "Agent rules" }], messages: [{ role: "user", content: "hello" }] }),
    });
    const catalogBrain = new ModelBrain({
      gateway: fakeGateway,
      agent: makeAgent("claude-sonnet-5-5"),
      session: "thread-session-catalog",
      conversation: () => ({ system: [{ text: "Agent rules" }], messages: [{ role: "user", content: "hey" }] }),
    });

    const io = { signal: new AbortController().signal, executeTool: async () => ({ content: "" }) };
    for await (const _ of customBrainA.run(turnInput as never, io)) {
      // drain
    }
    for await (const _ of customBrainB.run(turnInput as never, io)) {
      // drain
    }
    for await (const _ of catalogBrain.run(turnInput as never, io)) {
      // drain
    }

    const expected = opencodeAgentSession("01950000-0000-7000-8000-0000000000a1");
    expect(expected).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(capturedSessions).toEqual([expected, expected, "thread-session-catalog"]);
  });
});

describe("Corvus Onda 2A orchestration helpers", () => {
  test("corvusTurnWrapUpCap returns null for interactive hop<=1 and tiered soft/hard caps when CORVUS_ERP_FORK=1", () => {
    setEnv("CORVUS_ERP_FORK", undefined);
    expect(corvusTurnWrapUpCap({ hop: 2, background: false, hasWorkId: false })).toBeNull();

    setEnv("CORVUS_ERP_FORK", "1");
    expect(corvusTurnWrapUpCap({ hop: 0, background: false, hasWorkId: false })).toBeNull();
    expect(corvusTurnWrapUpCap({ hop: 1, background: false, hasWorkId: false })).toBeNull();
    expect(corvusTurnWrapUpCap({ hop: 2, background: false, hasWorkId: false })).toEqual({ soft: 40, hard: 45 });
    expect(corvusTurnWrapUpCap({ hop: 2, background: false, hasWorkId: true })).toEqual({ soft: 50, hard: 55 });
    expect(corvusTurnWrapUpCap({ hop: 1, background: true, hasWorkId: false })).toEqual({ soft: 35, hard: 40 });
    expect(corvusWrapUpNudge(3)).toContain("3 turn(s) remaining");
    expect(corvusWrapUpNudge(3)).not.toContain("exact saved file names/paths");
    expect(corvusFinalWrapUpNudge(false)).toContain("Final turn before wrap-up");
    expect(corvusFinalWrapUpNudge(true)).toContain("hand_off");
    expect(corvusFinalWrapUpTriggerTurn(40, true)).toBe(38);
    expect(corvusFinalWrapUpTriggerTurn(40, false)).toBe(39);
  });

  test("corvusSteeringCutoffTurns, corvusEmptyReplyRetries, corvusLearnDelayMs, corvusMemoryBudgetChars and priority routine names", () => {
    setEnv("CORVUS_ERP_FORK", undefined);
    expect(corvusSteeringCutoffTurns()).toBe(Number.POSITIVE_INFINITY);
    expect(corvusEmptyReplyRetries()).toBe(0);
    expect(corvusLearnDelayMs()).toBe(0);
    expect(corvusMemoryBudgetChars(3500)).toBe(3500);

    setEnv("CORVUS_ERP_FORK", "1");
    expect(corvusSteeringCutoffTurns()).toBe(25);
    expect(corvusEmptyReplyRetries()).toBe(2);
    expect(corvusLearnDelayMs()).toBe(5_000);
    expect(corvusMemoryBudgetChars(3500)).toBe(8000);
    setEnv("CORVUS_MEMORY_BUDGET_CHARS", "6000");
    expect(corvusMemoryBudgetChars(3500)).toBe(6000);
    expect(corvusEmptyReasoningNudge(false)).toContain("visible reply text");
    expect(corvusEmptyReasoningNudge(true)).toContain("NO_REPLY");

    setEnv("CORVUS_PRIORITY_WEBHOOK_ROUTINES", "whatsapp-entrada,rh-webhook");
    expect(corvusIsPriorityRoutineName("whatsapp-entrada")).toBe(true);
    expect(corvusIsPriorityRoutineName("rh-webhook")).toBe(true);
    expect(corvusIsPriorityRoutineName("other-routine")).toBe(false);
    expect(corvusIsPriorityRoutineName(null)).toBe(false);
  });

  test("CORVUS_CONFERENCE_PROOF_SQL_RE matches plain and markdown-prefixed conference proofs", () => {
    const jsRe = new RegExp(CORVUS_CONFERENCE_PROOF_SQL_RE.replaceAll("[[:space:]]", "\\s").replaceAll("[[]", "\\[").replaceAll("[]]", "\\]"), "i");
    expect(jsRe.test("[Conferência] Planilha entregue e conferida com sucesso.")).toBe(true);
    expect(jsRe.test("**[Conferência]** Planilha entregue e conferida.")).toBe(true);
    expect(jsRe.test("> [Conferencia] Conferido no ERP e enviado.")).toBe(true);
    expect(jsRe.test("### [Conferência] Tudo certo.")).toBe(true);
    expect(jsRe.test("Texto solto sem prefixo [Conferência] no meio.")).toBe(false);
  });
});
