import { describe, expect, test } from "bun:test";
import { CODING_PLANS, learnPlanModels } from "@agenteschat/providers/plans";
import type { TFunction } from "i18next";
import type { AgentBrain } from "../src/api/types";
import {
  brainLine,
  engineOfBrain,
  engineOfExecutor,
  engineStateOfOption,
  runCodeLocksShell,
  runCodeNote,
  thinksWith,
} from "../src/lib/brain";
import {
  ADVANCED_DEFAULTS,
  advancedContents,
  advancedDefaults,
  advancedParts,
  effortChoiceOf,
  effortChoices,
  effortLevelsFor,
  effortLevelsOf,
  effortOf,
  effortTextOf,
  effortToSave,
  effortWithModel,
  isAdvancedDefault,
  shownEffort,
  viewSpeedFits,
} from "../src/lib/brain-advanced";
import { autoContextLine, contextChoices } from "../src/lib/context-limits";

describe("the engine an agent thinks with", () => {
  test("agents.brain maps to its engine; the API and anything unknown is the agent itself", () => {
    expect(engineOfBrain("claude_code")).toBe("claude_code");
    expect(engineOfBrain("codex")).toBe("codex");
    expect(engineOfBrain("model")).toBe("agent");
    expect(engineOfBrain("something_new")).toBe("agent");
    expect(engineOfBrain(null)).toBe("agent");
    expect(engineOfBrain(undefined)).toBe("agent");
  });

  test("a mission's executor maps to the same engines", () => {
    expect(engineOfExecutor("claude")).toBe("claude_code");
    expect(engineOfExecutor("codex")).toBe("codex");
    expect(engineOfExecutor("agent")).toBe("agent");
    expect(engineOfExecutor(null)).toBe("agent");
  });

  test("an option is off when it can't run now or its computer is offline; the API never is", () => {
    const online = { online: true };
    const offline = { online: false };
    expect(engineStateOfOption({ kind: "claude_code", available: true }, online)).toBe("idle");
    expect(engineStateOfOption({ kind: "claude_code", available: true }, offline)).toBe("off");
    expect(engineStateOfOption({ kind: "codex", available: false }, online)).toBe("off");
    expect(engineStateOfOption({ kind: "codex", available: true }, null)).toBe("idle");
    expect(engineStateOfOption({ kind: "model", available: true }, offline)).toBe("idle");
    expect(engineStateOfOption({ kind: "model", available: false })).toBe("idle");
  });
});

describe("what thinks, in one sentence", () => {
  const WORDS: Record<string, string> = {
    "brain.line.claude": "{{model}} pelo plano do Claude",
    "brain.line.chatgpt": "{{model}} pelo plano do ChatGPT",
    "brain.line.coding": "{{model}} pelo {{plan}}",
    "brain.line.claudeOf": "{{model}} pelo plano do Claude de {{owner}}",
    "brain.line.chatgptOf": "{{model}} pelo plano do ChatGPT de {{owner}}",
    "brain.line.codingOf": "{{model}} pelo {{plan}} de {{owner}}",
    "aiAccounts.connect.claude_code": "Claude",
    "aiAccounts.connect.codex": "ChatGPT",
    "brain.line.chatgptAuto": "Plano do ChatGPT",
    "brain.line.on": "{{line}} no {{computer}}",
  };
  const t = ((key: string, o: Record<string, string> = {}) =>
    (WORDS[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, k: string) => o[k] ?? "")) as unknown as TFunction;

  test("the model by the plan that pays for it, and whose plan for someone who doesn't see its computer", () => {
    expect(thinksWith(t, "claude", "Sonnet")).toBe("Sonnet pelo plano do Claude");
    expect(thinksWith(t, "chatgpt", "GPT-6.1 Terra")).toBe("GPT-6.1 Terra pelo plano do ChatGPT");
    expect(thinksWith(t, "opencode", "DeepSeek V4.1 Flash")).toBe("DeepSeek V4.1 Flash pelo OpenCode Go");
    expect(thinksWith(t, "claude", "Sonnet", "João")).toBe("Sonnet pelo plano do Claude de João");
    expect(thinksWith(t, "chatgpt", "GPT-6 Sol", "João")).toBe("GPT-6 Sol pelo plano do ChatGPT de João");
    expect(thinksWith(t, "zai", "GLM-5.3", "João")).toBe("GLM-5.3 pelo GLM Coding de João");
  });

  test("an agent's line names the computer only beside another; the maker's mark stays, the API is its model's label", () => {
    expect(brainLine(t, { kind: "claude_code", model: "Sonnet", computer: "MacBook" }, "", { owner: "João" })).toEqual({
      text: "Sonnet pelo plano do Claude",
      short: "Sonnet",
      kind: "claude_code",
      mark: "claude_code",
    });
    expect(brainLine(t, { kind: "claude_code", model: "Sonnet" }, "", { owner: "João" }).text).toBe(
      "Sonnet pelo plano do Claude de João",
    );
    expect(
      brainLine(
        t,
        { kind: "claude_code", model: "DeepSeek V4.1 Flash", provider: "opencode", computer: "MacBook" },
        "",
      ),
    ).toEqual({
      text: "DeepSeek V4.1 Flash pelo OpenCode Go",
      short: "DeepSeek V4.1 Flash",
      kind: "claude_code",
      mark: "opencode",
    });
    // The plan alone names no model: nothing shorter to say than the line.
    expect(brainLine(t, { kind: "codex", model: "auto" }, "")).toMatchObject({ text: "Plano do ChatGPT", short: null });
    const two = [{ brain: { computer: "MacBook" } }, { brain: { computer: "Servidor" } }];
    expect(
      brainLine(t, { kind: "claude_code", model: "Sonnet", computer: "MacBook" }, "", { agents: two }),
    ).toMatchObject({
      text: "Sonnet pelo plano do Claude no MacBook",
      short: "Sonnet",
    });
    expect(brainLine(t, { kind: "model", model: null }, "Claude Sonnet 5.5")).toEqual({
      text: "Claude Sonnet 5.5",
      short: null,
      kind: "agent",
      mark: null,
    });
    // Automático on the API: the maker its models come from, never a generic mark.
    expect(brainLine(t, { kind: "model", model: null, maker: "openai" }, "Automático").mark).toBe("openai");
  });
});

describe("Velocidade (ADR 0149)", () => {
  const t = ((key: string) => key) as unknown as TFunction;
  type Fits = Parameters<typeof viewSpeedFits>[0];
  const view = (over: Partial<Fits> = {}): Fits => ({
    brain: "codex",
    effectiveModel: "gpt-6.1-sol",
    account: null,
    accounts: [],
    ...over,
  });

  test("shows on a ChatGPT sign-in with a model that has it, Automático included", () => {
    expect(viewSpeedFits(view())).toBe(true);
    expect(viewSpeedFits(view({ effectiveModel: "auto" }))).toBe(true);
    expect(
      viewSpeedFits(view({ account: "a", accounts: [{ id: "a", provider: null } as AgentBrain["accounts"][number]] })),
    ).toBe(true);
  });

  test("hides on any other model, brain or sign-in, and on the right hand", () => {
    expect(viewSpeedFits(view({ effectiveModel: "gpt-5.5" }))).toBe(false);
    expect(viewSpeedFits(view({ brain: "claude_code", effectiveModel: "sonnet" }))).toBe(false);
    expect(viewSpeedFits(view({ brain: "model", effectiveModel: null }))).toBe(false);
    expect(viewSpeedFits(view({ scope: "workspace" }))).toBe(false);
    expect(viewSpeedFits(view({ scope: "mine" }))).toBe(false);
  });

  test("the advanced settings hold no API switch: nothing says it waits for the computer", () => {
    expect(advancedParts(t, "pt-BR", { kind: "claude_code", autoModel: false, now: ADVANCED_DEFAULTS })).toEqual([]);
    expect(isAdvancedDefault("claude_code", ADVANCED_DEFAULTS)).toBe(true);
  });

  test("Só esta conta counts as a change from the defaults, and Voltar ao padrão turns it off", () => {
    const pinned = { ...ADVANCED_DEFAULTS, accountPinned: true };
    expect(advancedParts(t, "pt-BR", { kind: "claude_code", autoModel: false, now: pinned })).toEqual([
      "agentPage.work.brain.pinned",
    ]);
    expect(isAdvancedDefault("claude_code", pinned)).toBe(false);
    expect(advancedDefaults("claude_code", pinned)).toEqual({ ...ADVANCED_DEFAULTS, accountPinned: false });
    expect(isAdvancedDefault("claude_code", { ...ADVANCED_DEFAULTS, accountPinned: false })).toBe(true);
  });

  test("Rápida counts as a change from the defaults and is named wherever they are", () => {
    const now = { ...ADVANCED_DEFAULTS, speed: "fast" as const };
    expect(isAdvancedDefault("codex", now)).toBe(false);
    expect(advancedParts(t, "pt-BR", { kind: "codex", autoModel: false, now })).toEqual([
      "agentPage.work.brain.advanced.speed",
    ]);
    expect(advancedParts(t, "pt-BR", { kind: "codex", autoModel: false, now: ADVANCED_DEFAULTS })).toEqual([]);
    expect(advancedContents(t, { kind: "codex", autoModel: false, speed: true })).toBe(
      "agentPage.work.brain.advanced.contents.fixedSpeed",
    );
    expect(advancedContents(t, { kind: "codex", autoModel: true, speed: true })).toBe(
      "agentPage.work.brain.advanced.contents.autoSpeed",
    );
    expect(advancedContents(t, { kind: "codex", autoModel: false })).toBe(
      "agentPage.work.brain.advanced.contents.fixed",
    );
  });

  test("an API key with a fixed model has an effort; on Automático only its context", () => {
    const high = { ...ADVANCED_DEFAULTS, effort: "high" as const };
    expect(advancedContents(t, { kind: "model", autoModel: false })).toBe(
      "agentPage.work.brain.advanced.contents.modelFixed",
    );
    expect(advancedContents(t, { kind: "model", autoModel: true })).toBe(
      "agentPage.work.brain.advanced.contents.model",
    );
    expect(advancedParts(t, "pt-BR", { kind: "model", autoModel: false, now: high })).toEqual([
      "agentPage.work.brain.advanced.effort",
    ]);
    expect(advancedParts(t, "pt-BR", { kind: "model", autoModel: true, now: high })).toEqual([]);
    expect(isAdvancedDefault("model", high)).toBe(false);
    // "Voltar ao padrão" on a key: no effort, the provider's default; a chosen medium is a level there, said as one.
    expect(advancedDefaults("model", high).effort).toBeNull();
    expect(isAdvancedDefault("model", { ...ADVANCED_DEFAULTS, effort: null })).toBe(true);
    const medium = { ...ADVANCED_DEFAULTS, effort: "medium" as const };
    expect(advancedParts(t, "pt-BR", { kind: "model", autoModel: false, now: medium })).toEqual([
      "agentPage.work.brain.advanced.effort",
    ]);
    expect(advancedParts(t, "pt-BR", { kind: "claude_code", autoModel: false, now: medium })).toEqual([]);
  });

  test("a saved non-preset cap stays visible on this agent alone and can be cleared", () => {
    const model = { contextWindow: 1_000_000 };
    expect(contextChoices(model, 120_000)).toEqual([120_000, 200_000, 400_000, 1_000_000]);
    expect(contextChoices(model, null)).toEqual([200_000, 400_000, 1_000_000]);
    expect(contextChoices({ contextWindow: 128_000 }, 120_000)).toEqual([120_000]);
    expect(contextChoices({ contextWindow: 64_000 }, 120_000)).toEqual([]);
    expect(contextChoices({ id: "large[1m]" })).toEqual([200_000, 400_000, 1_000_000]);
  });

  test("Go's levels are scoped to the plan, including when the model is chosen by alias", () => {
    try {
      learnPlanModels({
        opencode: [{ id: "flash", label: "Flash", alias: "sonnet", efforts: ["low", "high", "max"] }],
      });
      expect(effortLevelsFor("claude_code", "sonnet", [], { provider: "opencode" })).toEqual(["low", "high", "max"]);
      expect(effortLevelsFor("claude_code", "flash", [])).toEqual(["low", "medium", "high"]);
    } finally {
      learnPlanModels({ opencode: CODING_PLANS.opencode.claudeCode.models });
    }
  });

  test("Esforço's choices: Automático leads on a plan whatever the model; a key's empty value is the model's own", () => {
    const levels = ["low", "medium", "high"] as const;
    expect(effortChoices("claude_code", false, levels)).toEqual(["auto", "low", "medium", "high"]);
    expect(effortChoices("model", false, levels)).toEqual(["", "low", "medium", "high"]);
    // The Automático model picks it; a model with no level has none: one read-only choice, the field stays.
    expect(effortChoices("claude_code", true, levels)).toEqual(["auto"]);
    expect(effortChoices("cursor", false, [])).toEqual([""]);
    // As stored: automatic stays Automático, nothing stored on a plan is the CLI's own (never shown as Médio).
    expect(effortChoiceOf("claude_code", false, levels, "auto")).toBe("auto");
    expect(effortChoiceOf("claude_code", false, levels, null)).toBeNull();
    expect(effortChoiceOf("claude_code", false, levels, "max")).toBe("high");
    expect(effortChoiceOf("model", false, levels, null)).toBe("");
    expect(effortChoiceOf("model", false, ["low", "high", "max"], "medium")).toBe("high");
    expect(effortChoiceOf("model", false, ["low", "high", "max"], "xhigh")).toBe("high");
    expect(effortChoiceOf("model", false, levels, "auto")).toBe("");
    expect(effortToSave("")).toBe("auto");
    expect(effortToSave("high")).toBe("high");
    // A model change keeps the effort, Automático included; the Automático model takes Automático.
    expect(effortWithModel("opus", "auto")).toBe("auto");
    expect(effortWithModel("opus", "high")).toBe("high");
    expect(effortWithModel("auto", "high")).toBe("auto");
  });

  test("each model offers the levels its catalog row lists, else up to high; a stored level shows as stored", () => {
    expect(effortLevelsOf("model", "claude-sonnet-5-5")).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(effortLevelsOf("claude_code", "claude-opus-5-5[1m]")).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(effortLevelsOf("model", "gpt-6.2-sol")).toEqual(["low", "medium", "high"]);
    expect(effortLevelsOf("claude_code", "some-plan-model")).toEqual(["low", "medium", "high"]);
    expect(effortLevelsOf("codex", "gpt-6.2-sol")).toEqual(["low", "medium", "high"]);
    expect(effortLevelsOf("antigravity", "gemini-4-argon-high")).toEqual([]);
    expect(effortLevelsOf("antigravity", "gemini-pro-orchestrator-neon")).toEqual([]);
    expect(effortLevelsOf("antigravity", "gemini-4-neon")).toEqual([]);
    expect(effortLevelsOf("antigravity", "gemini-4-argon")).toEqual(["low", "medium", "high"]);
    const agy = [
      {
        kind: "antigravity" as const,
        models: [
          { value: "gemini-4-neon-high", label: "Gemini 4 Neon (High)", modelId: "gemini-4-neon" },
          { value: "gemini-4-argon-high", label: "Gemini 4 Argon (High)", modelId: "gemini-4-argon" },
        ],
        defaultModel: null,
      },
    ];
    expect(effortLevelsFor("antigravity", "gemini-4-argon-high", agy)).toEqual([]);
    expect(effortLevelsFor("antigravity", "gemini-pro-orchestrator-neon", agy)).toEqual([]);
    expect(effortLevelsOf("cursor", "claude-opus-5-5")).toEqual([]);
    // The pickers before the one AI choice name no model: their fixed lists.
    expect(effortLevelsOf("claude_code")).toEqual(["low", "medium", "high", "max"]);
    expect(effortLevelsOf("model")).toEqual(["low", "medium", "high"]);
    // A brain's default and its aliases go by their catalog id.
    const claude = [
      {
        kind: "claude_code" as const,
        models: [{ value: "sonnet", label: "Sonnet", modelId: "claude-sonnet-5-5" }],
        defaultModel: "sonnet",
      },
    ];
    expect(effortLevelsFor("claude_code", null, claude)).toEqual(["low", "medium", "high", "xhigh", "max"]);
    // A Devin family takes the levels its account listed for it, past high too.
    const devin = [
      {
        kind: "devin" as const,
        models: [{ value: "swe-2", label: "SWE-2", efforts: ["medium" as const, "high" as const, "max" as const] }],
        defaultModel: null,
      },
    ];
    expect(effortLevelsFor("devin", "swe-2", devin)).toEqual(["medium", "high", "max"]);
    // So does a Codex model; one its computer lists no levels for stops at high.
    const codex = [
      {
        kind: "codex" as const,
        models: [
          {
            value: "gpt-6.2-sol",
            label: "GPT-6.2 Sol",
            modelId: "gpt-6.2-sol",
            efforts: ["high" as const, "xhigh" as const, "max" as const],
          },
          { value: "gpt-9", label: "GPT-9" },
        ],
        defaultModel: "gpt-6.2-sol",
      },
    ];
    expect(effortLevelsFor("codex", "gpt-6.2-sol", codex)).toEqual(["high", "xhigh", "max"]);
    expect(effortLevelsFor("codex", null, codex)).toEqual(["high", "xhigh", "max"]);
    expect(effortLevelsFor("codex", "gpt-9", codex)).toEqual(["low", "medium", "high"]);
    expect(shownEffort("max", ["low", "medium", "high"])).toBe("high");
    expect(shownEffort("xhigh", ["low", "medium", "high", "xhigh", "max"])).toBe("xhigh");
    expect([null, "auto", "low", "medium", "high", "xhigh", "max"].map((e) => effortOf("model", e))).toEqual([
      null,
      null,
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect([null, "auto", "max"].map((e) => effortOf("codex", e))).toEqual(["medium", "medium", "max"]);
    expect(([null, "medium", "high"] as const).map((e) => effortTextOf("model", e))).toEqual([
      "none",
      "mediumKey",
      "high",
    ]);
    expect(effortTextOf("codex", "medium")).toBe("medium");
  });
});

describe("the line under Automático for the context", () => {
  const t = ((key: string, o: Record<string, string> = {}) =>
    o.size ? `${key} ${o.size}` : key) as unknown as TFunction;

  test("Claude Code and Codex say they summarise at 200K; other programs and a key, the model's window", () => {
    expect(autoContextLine(t, "claude_code")).toBe("agentPage.work.brain.contextText.autoSummarizes 200K");
    expect(autoContextLine(t, "codex")).toBe("agentPage.work.brain.contextText.autoSummarizes 200K");
    for (const kind of ["model", "cursor", "opencode", "antigravity", null])
      expect(autoContextLine(t, kind)).toBe("agentPage.work.brain.contextText.auto");
  });
});

describe("Run code on a computer brain (ADR 0252 addendum)", () => {
  test("only the Run code area of an agent thinking with a coding CLI says it locks the shell", () => {
    for (const kind of ["claude_code", "codex", "cursor", "opencode", "grok", "antigravity", "devin"])
      expect(runCodeLocksShell("sandbox", kind)).toBe(true);
    for (const kind of ["model", null, undefined]) expect(runCodeLocksShell("sandbox", kind)).toBe(false);
    expect(runCodeLocksShell("browser", "claude_code")).toBe(false);
    expect(runCodeLocksShell(undefined, "claude_code")).toBe(false);
  });

  test("at Files only, Claude Code keeps its own file tools; any other CLI says plainly it works through ours", () => {
    const say = (key: string) => key;
    const tt = say as unknown as Parameters<typeof runCodeNote>[0];
    expect(runCodeNote(tt, "sandbox", "claude_code", "read")).toBe("access.filesOnlyShell");
    for (const kind of ["codex", "cursor", "opencode", "grok", "antigravity", "devin"])
      expect(runCodeNote(tt, "sandbox", kind, "read")).toBe("access.filesOnlyLocked");
    expect(runCodeNote(tt, "sandbox", "codex", "none")).toBe("access.lockedShell");
    expect(runCodeNote(tt, "sandbox", "model", "read")).toBeNull();
    expect(runCodeNote(tt, "drive", "claude_code", "read")).toBeNull();
  });
});
