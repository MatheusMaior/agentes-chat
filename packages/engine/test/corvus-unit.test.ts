import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Agent } from "../src/agents";
import { ModelBrain, opencodeAgentSession } from "../src/brains/model";
import { corvusCodexSlots, corvusSkipScheduledRoutine, normalizeCorvusToolInput } from "../src/corvus";
import type { ModelGateway } from "../src/gateway";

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
