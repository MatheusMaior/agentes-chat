import { afterEach, describe, expect, test } from "bun:test";
import {
  ACCOUNTS_PROTOCOL,
  ANTIGRAVITY_MAC_PROTOCOL,
  ANTIGRAVITY_WINDOWS_PROTOCOL,
  BRAIN_PROTOCOL,
  CLI_COPIES_PROTOCOL,
  CODEX_UNELEVATED_PROTOCOL,
  CODEX_WINDOWS_PROTOCOL,
  CONTEXT_LIMIT_PROTOCOL,
  DEVIN_PROTOCOL,
  GROK_WINDOWS_PROTOCOL,
  MISSION_PROTOCOL,
  OPENCODE_ACP_PROTOCOL,
  SPEED_PROTOCOL,
} from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import { clearLearnedModels, MODEL_CATALOG, setLearnedModels } from "@agenteschat/providers";
import { CODING_PLANS, claudeCodeModel, learnPlanModels, planOf } from "@agenteschat/providers/plans";
import {
  ConflictError,
  canTalkTo,
  deleteAccount,
  ForbiddenError,
  getAgentBrain,
  NO_PERSON,
  newAgentBrainMachines,
  releaseAgents,
  removeMachine,
  setAgentAudience,
  setAgentBrain,
  setAgentComputerTarget,
  TARGET_WAKE_DELAY_MS,
  takeBackPlan,
  updateAgent,
  ValidationError,
} from "../src";
import {
  brainModelId,
  brainModelLabel,
  brainModelOptions,
  brainOf,
  brainOptions,
  CLAUDE_CODE_MODELS,
  defaultBrainModel,
  executorBrain,
  normalizeBrainModel,
  withListed,
} from "../src/brain-settings";
import { accountFields, contextFields, recordPlanUsage, speedFields } from "../src/brains/claude-code";
import { brainAccountFor, brainSpeedFor, planIsOwners } from "../src/brains/select";
import { paysExtraUsage } from "../src/usage-pause";
import { addMember, everyoneWithout, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

const mac = (patch: Record<string, unknown> = {}) => ({
  id: "m1",
  name: "mac",
  protocol: BRAIN_PROTOCOL,
  execAllowed: true,
  executors: { claude: { version: "2.1.300" }, detectedAt: "2026-10-17" },
  online: true,
  lastSeenAt: new Date(),
  deletedAt: null,
  ...patch,
});

describe("brain settings", () => {
  test("a coding plan's models: any of them by id, its aliases named after what they run there", () => {
    // Each family's newest model no alias runs yet by its full id, before its alias.
    expect(brainModelOptions("claude_code").map((o) => o.label)).toEqual([
      "Fable 5.2",
      "Opus 5.6",
      "Opus 5.5",
      "Sonnet 5.6",
      "Sonnet 5.5",
      "Haiku 5.5",
    ]);
    // A Claude family Claude Code has no alias for (one offered to verified organizations only) is never offered.
    const prices = { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 };
    setLearnedModels({
      "claude-mythos-9": { provider: "anthropic", label: "Claude Mythos 9", prices, serverSideFallback: false },
    });
    expect(brainModelOptions("claude_code").some((o) => o.value === "claude-mythos-9")).toBe(false);
    clearLearnedModels();
    // Fable runs under Claude Code's own alias, and a full id is kept as its alias.
    expect(normalizeBrainModel("claude_code", "fable")).toBe("fable");
    expect(normalizeBrainModel("claude_code", "claude-fable-5-2")).toBe("fable");
    expect(brainModelId("claude_code", "fable")).toBe("claude-fable-5-2");
    expect(brainModelLabel("claude_code", "fable")).toBe("Fable 5.2");
    expect(brainModelLabel("claude_code", "claude-fable-5-2")).toBe("Fable 5.2");
    expect(brainModelOptions("codex").every((o) => o.modelId?.startsWith("gpt"))).toBe(true);
    // Codex offers the catalog's OpenAI rows, the Astras among them; the newest Sol is its default.
    expect(brainModelOptions("codex").map((o) => o.label)).toEqual([
      "GPT-6.3 Astra",
      "GPT-6.2 Astra",
      "GPT-6.2 Sol",
      "GPT-6 Astra",
      "GPT-6.1 Sol",
      "GPT-6.1 Terra",
      "GPT-6 Sol",
      "GPT-6 Luna",
    ]);
    expect(brainModelOptions("codex")[0]).toMatchObject({
      value: "gpt-6.3-astra",
      modelId: "gpt-6.3-astra",
      contextWindow: 1_050_000,
    });
    expect(normalizeBrainModel("codex", "gpt-6-astra")).toBe("gpt-6-astra");
    // An image model never thinks: one the catalog doesn't know yet is refused too, on every brain.
    for (const [kind, model] of [
      ["codex", "gpt-image-2.5"],
      ["codex", "gpt-image-1"],
      ["antigravity", "imagen-4"],
      ["opencode", "openai/gpt-image-1"],
    ] as const)
      expect(() => normalizeBrainModel(kind, model)).toThrow("is an image model");
    expect(() => normalizeBrainModel("codex", "gpt-image-2.5", "gpt-image-2.5")).toThrow("is an image model");
    expect(normalizeBrainModel("codex", "gpt-6.3-astra")).toBe("gpt-6.3-astra");
    // A plan runs its maker's models alone: another maker's is refused, not stored for runs that can't use it.
    for (const [kind, model] of [
      ["codex", "claude-opus-5-5"],
      ["codex", "opus"],
      ["codex", "gemini-4-argon"],
      ["antigravity", "gpt-6.1"],
      ["antigravity", "claude-sonnet-5-5"],
      ["grok", "gpt-6-luna"],
    ] as const)
      expect(() => normalizeBrainModel(kind, model)).toThrow("doesn't run on");
    expect(normalizeBrainModel("antigravity", "gemini-4-argon-high")).toBe("gemini-4-argon-high");
    expect(normalizeBrainModel("grok", "grok-4.7")).toBe("grok-4.7");
    expect(normalizeBrainModel("cursor", "claude-opus-5-5-high")).toBe("claude-opus-5-5-high");
    expect(normalizeBrainModel("opencode", "anthropic/claude-opus-5-5")).toBe("anthropic/claude-opus-5-5");
    // An alias the plan leaves out, or "Automático", is its main model; the value stays an alias.
    expect(brainModelLabel("claude_code", "opus", "zai")).toBe("GLM-5.3");
    expect(brainModelLabel("claude_code", "auto", "minimax")).toBe("MiniMax M3.1 Flash");
    expect(brainModelLabel("claude_code", "opus")).toBe("Opus 5.5");
    expect(normalizeBrainModel("claude_code", "haiku")).toBe("haiku");
    // One of a plan's other models is stored by its id and named after it there; while Claude thinks it runs Sonnet.
    expect(normalizeBrainModel("claude_code", "deepseek-v4.1-flash")).toBe("deepseek-v4.1-flash");
    expect(normalizeBrainModel("claude_code", "k3-256k")).toBe("k3-256k");
    expect(brainModelLabel("claude_code", "deepseek-v4.1-flash", "opencode")).toBe("DeepSeek V4.1 Flash");
    expect(brainModelLabel("claude_code", "deepseek-v4.1-flash", "kimi")).toBe("Kimi for Coding");
    expect(brainModelLabel("claude_code", "deepseek-v4.1-flash")).toBe("Sonnet 5.5");
    expect(brainModelLabel("claude_code", "auto")).toBe("auto");
  });

  test("a Claude alias is named with its version from the catalog row it runs, so a new row renames it", () => {
    for (const o of CLAUDE_CODE_MODELS) {
      const row = MODEL_CATALOG[o.modelId ?? ""];
      expect(row?.provider).toBe("anthropic");
      expect(`Claude ${o.label}`).toBe(row?.label ?? "");
      expect(o.label).toMatch(/^[A-Z][a-z]+ \d+(\.\d+)*$/);
    }
  });

  test("stored values read back; executors map to brains", () => {
    expect(brainOf("claude_code")).toBe("claude_code");
    expect(brainOf("robot")).toBe("model");
    expect(brainOf(null)).toBe("model");
    expect(executorBrain("claude")).toBe("claude_code");
    expect(executorBrain("codex")).toBe("codex");
    expect(executorBrain("agent")).toBe("model");
  });

  test("models: Claude Code aliases mapped to today's ids, Codex free text, defaults", () => {
    expect(normalizeBrainModel("claude_code", "Opus")).toBe("opus");
    expect(normalizeBrainModel("claude_code", "claude-sonnet-5-5")).toBe("sonnet");
    expect(normalizeBrainModel("claude_code", null)).toBeNull();
    expect(() => normalizeBrainModel("claude_code", "gpt-6-sol")).toThrow();
    expect(normalizeBrainModel("codex", "gpt-6.1-codex")).toBe("gpt-6.1-codex");
    expect(() => normalizeBrainModel("codex", "rm -rf /")).toThrow();
    expect(() => normalizeBrainModel("model", "opus")).toThrow();
    expect(defaultBrainModel("claude_code")).toBe("sonnet");
    expect(defaultBrainModel("codex")).toBe("gpt-6.2-sol");
    expect(defaultBrainModel("model")).toBeNull();
    expect(brainModelId("claude_code", "opus")).toBe("claude-opus-5-5");
    expect(brainModelId("claude_code", null)).toBe("claude-sonnet-5-5");
    expect(brainModelId("codex", "gpt-6.1-codex")).toBe("gpt-6.1-codex");
  });

  test("Claude Code and Codex: what the computer's CLI lists joins their own list, so a newer model shows", () => {
    const executors = {
      claude: {
        version: "2.1.325",
        models: [
          { id: "opus", label: "Opus 5.5", resolved: "claude-opus-5-5" },
          { id: "claude-opus-5-5", label: "Opus 5.5" },
          { id: "zephyr", label: "Zephyr 1", resolved: "claude-zephyr-1" },
          { id: "claude-zephyr-1", label: "Zephyr 1 (full id)" },
          { id: "claude-sonnet-5-5-20260101", label: "Sonnet 5.5 (dated)" },
          { id: "claude-opus-4-8", label: "Opus 4.8", overflow: true },
        ],
      },
      codex: {
        version: "codex-cli 0.180.0",
        models: [
          { id: "gpt-6.2-sol", label: "gpt-6.2-sol from the CLI" },
          { id: "gpt-9-nova", label: "GPT-9 Nova" },
          { id: "gpt-9-nova-mini" },
        ],
      },
      detectedAt: "x",
    };
    const options = brainOptions(mac({ executors }));
    const claude = options.find((o) => o.kind === "claude_code")?.models ?? [];
    // Its aliases as they were (order, names, catalog models), then what only the CLI lists, by the CLI's name (a
    // new alias's full id once, as the alias); its older models (overflow) are left out.
    expect(claude.map((o) => [o.value, o.label, o.modelId ?? null])).toEqual([
      ["fable", "Fable 5.2", "claude-fable-5-2"],
      ["claude-opus-5-6", "Opus 5.6", "claude-opus-5-6"],
      ["opus", "Opus 5.5", "claude-opus-5-5"],
      ["claude-sonnet-5-6", "Sonnet 5.6", "claude-sonnet-5-6"],
      ["sonnet", "Sonnet 5.5", "claude-sonnet-5-5"],
      ["haiku", "Haiku 5.5", "claude-haiku-5-5"],
      ["zephyr", "Zephyr 1", null],
      ["claude-sonnet-5-5-20260101", "Sonnet 5.5 (dated)", "claude-sonnet-5-5"],
    ]);
    // An agent already on an older one keeps it, by the CLI's name, on its page and its card.
    const kept = brainOptions(mac({ executors }), { current: "claude-opus-4-8" });
    expect(kept.find((o) => o.kind === "claude_code")?.models.at(-1)).toEqual({
      value: "claude-opus-4-8",
      label: "Opus 4.8",
    });
    expect(brainModelLabel("claude_code", "claude-opus-4-8", null, { executors })).toBe("Opus 4.8");
    expect(brainModelLabel("claude_code", "zephyr", null, { executors })).toBe("Zephyr 1");
    expect(claude.find((o) => o.value === "sonnet")?.recommended).toBe(true);
    const codex = options.find((o) => o.kind === "codex")?.models ?? [];
    expect(codex.slice(0, -2)).toEqual(brainModelOptions("codex"));
    expect(codex.slice(-2)).toEqual([
      { value: "gpt-9-nova", label: "GPT-9 Nova" },
      { value: "gpt-9-nova-mini", label: "gpt-9-nova-mini" },
    ]);
    // A runner that lists nothing (older than protocol 110) shows the catalog's alone.
    expect(brainOptions(mac()).find((o) => o.kind === "codex")?.models).toEqual(brainModelOptions("codex"));
    expect(withListed(CLAUDE_CODE_MODELS)).toEqual([...CLAUDE_CODE_MODELS]);
    // The levels the CLI lists for a model reach its picker, in the apps' words only.
    expect(
      withListed(CLAUDE_CODE_MODELS, [
        { id: "opus", efforts: ["low", "max", "ultra"] },
        { id: "zephyr", efforts: ["medium"] },
      ]).filter((m) => m.value === "opus" || m.value === "zephyr"),
    ).toEqual([
      expect.objectContaining({ value: "opus", efforts: ["low", "max"] }),
      { value: "zephyr", label: "zephyr", efforts: ["medium"] },
    ]);
    // A listed model with no catalog row is picked and saved as is, and runs as is on Claude's own sign-in.
    expect(normalizeBrainModel("claude_code", "zephyr")).toBe("zephyr");
    expect(claudeCodeModel(undefined, "zephyr")).toBe("zephyr");
    expect(normalizeBrainModel("codex", "gpt-9-nova")).toBe("gpt-9-nova");
    expect(brainModelLabel("claude_code", "zephyr")).toBe("zephyr");
    expect(() => normalizeBrainModel("claude_code", "Not A Model")).toThrow("Choose Fable");
    expect(() => normalizeBrainModel("claude_code", "default")).toThrow("Choose Fable");
    // On a computer, only a one-word name its CLI lists: a typo isn't saved to run as `--model typo`.
    expect(normalizeBrainModel("claude_code", "zephyr", null, { executors })).toBe("zephyr");
    expect(() => normalizeBrainModel("claude_code", "zephyrr", null, { executors })).toThrow("Choose Fable");
    expect(() => normalizeBrainModel("claude_code", "zephyr", null, mac())).toThrow("Choose Fable");
    expect(normalizeBrainModel("claude_code", "zephyr", "zephyr", mac())).toBe("zephyr");
    expect(() => normalizeBrainModel("claude_code", "gpt-9-nova")).toThrow("doesn't run on");
    // "Automático" and another plan's model still run Sonnet there.
    expect(claudeCodeModel(undefined, "auto")).toBe("sonnet");
    expect(claudeCodeModel(undefined, "deepseek-v4.1-flash")).toBe("sonnet");
  });

  test("Claude Code: an alias its CLI moved to a newer model shows that one, and the one before stays by its full id", () => {
    const listed = [
      { id: "opus", label: "Opus 9", resolved: "claude-opus-9" },
      { id: "sonnet", label: "Sonnet 5.5", resolved: "claude-sonnet-5-5" },
      { id: "claude-opus-5-5", label: "Opus 5.5", overflow: true },
      { id: "claude-opus-9", label: "Opus 9 (full id)" },
    ];
    const models = withListed(CLAUDE_CODE_MODELS, listed);
    expect(models.map((o) => [o.value, o.label, o.modelId ?? null])).toEqual([
      ["fable", "Fable 5.2", "claude-fable-5-2"],
      // No catalog row yet: no price or window, the CLI's name.
      ["opus", "Opus 9", null],
      ["claude-opus-5-5", "Opus 5.5", "claude-opus-5-5"],
      ["sonnet", "Sonnet 5.5", "claude-sonnet-5-5"],
      ["haiku", "Haiku 5.5", "claude-haiku-5-5"],
    ]);
    // Picking the one before on that computer pins it: saved and run by its full id, never turned back into the
    // alias; the new one's full id is kept as the alias.
    const machine = { executors: { claude: { version: "2.1.500", models: listed }, detectedAt: "x" } };
    expect(normalizeBrainModel("claude_code", "claude-opus-5-5", null, machine)).toBe("claude-opus-5-5");
    expect(claudeCodeModel(undefined, "claude-opus-5-5")).toBe("claude-opus-5-5");
    expect(normalizeBrainModel("claude_code", "claude-opus-9", null, machine)).toBe("claude-opus-9");
    expect(normalizeBrainModel("claude_code", "claude-sonnet-5-5", null, machine)).toBe("sonnet");
    // Where no computer says so, a full id is kept as the alias our list maps it to, as before.
    expect(normalizeBrainModel("claude_code", "claude-opus-5-5")).toBe("opus");
    // A context variant Claude Code lists (its real `initialize` shape) shows by its model's name and the variant,
    // and saves as is: the computer's list vouches for it.
    const variants = [
      { id: "fable", label: "Fable", resolved: "claude-fable-5-2" },
      { id: "claude-fable-5-2[1m]", label: "Fable", resolved: "claude-fable-5-2" },
    ];
    const withVariant = { executors: { claude: { version: "2.1.500", models: variants }, detectedAt: "x" } };
    expect(brainModelOptions("claude_code", withVariant).at(-1)).toMatchObject({
      value: "claude-fable-5-2[1m]",
      label: "Fable 5.2 · 1M",
      modelId: "claude-fable-5-2",
    });
    expect(normalizeBrainModel("claude_code", "claude-fable-5-2[1m]", null, withVariant)).toBe("claude-fable-5-2[1m]");
    expect(brainModelLabel("claude_code", "claude-fable-5-2[1m]", null, withVariant)).toBe("Fable 5.2 · 1M");
    expect(() => normalizeBrainModel("claude_code", "claude-fable-5-2[1m]", null, machine)).toThrow("Choose Fable");
    expect(() => normalizeBrainModel("claude_code", "claude-fable-5-2[1m]")).toThrow("Choose Fable");
    expect(brainModelOptions("claude_code", withVariant).at(-1)?.contextWindow).toBe(1_000_000);
    // A variant of an alias runs whole, never as `sonnet`.
    const aliasVariant = { id: "opus[1m]", label: "Opus", resolved: "claude-opus-5-5" };
    const withAliasVariant = {
      executors: { claude: { version: "2.1.500", models: [...variants, aliasVariant] }, detectedAt: "x" },
    };
    expect(normalizeBrainModel("claude_code", "opus[1m]", null, withAliasVariant)).toBe("opus[1m]");
    expect(claudeCodeModel(undefined, "opus[1m]")).toBe("opus[1m]");
    expect(brainModelLabel("claude_code", "opus[1m]", null, withAliasVariant)).toBe("Opus 5.5 · 1M");
    // A moved alias the catalog knows takes that row.
    expect(
      withListed(CLAUDE_CODE_MODELS, [{ id: "opus", label: "Fable 5.2", resolved: "claude-fable-5-2" }])[1],
    ).toEqual({ value: "opus", label: "Fable 5.2", modelId: "claude-fable-5-2" });
  });

  test("a Codex model offers the efforts its CLI lists for it, one the catalog has or not", () => {
    const efforts = ["low", "medium", "high", "xhigh", "max", "ultra"];
    const codex = {
      version: "codex-cli 0.177.0",
      models: [
        { id: "gpt-6.2-sol", efforts },
        { id: "gpt-9", efforts },
      ],
    };
    const models = brainModelOptions("codex", { executors: { codex } });
    const of = (value: string) => models.find((m) => m.value === value)?.efforts;
    // Less one the apps have no name for.
    expect(of("gpt-6.2-sol")).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(of("gpt-9")).toEqual(["low", "medium", "high", "xhigh", "max"]);
    // One it doesn't list, and a runner that lists none.
    expect(of("gpt-6-luna")).toBeUndefined();
    expect(brainModelOptions("codex").some((m) => m.efforts)).toBe(false);
  });

  test("Claude Code: an alias is named by the model it runs on that computer's CLI, never by the alias alone", () => {
    const on = (version: string, models?: { id: string; label?: string; resolved?: string }[]) => ({
      executors: { claude: { version, ...(models ? { models } : {}) }, detectedAt: "x" },
    });
    const shown = (machine: ReturnType<typeof on>) =>
      brainModelOptions("claude_code", machine).map((o) => [o.value, o.label, o.modelId ?? null]);
    const moved = [
      ["fable", "Fable 5.2", "claude-fable-5-2"],
      ["opus", "Opus 5.6", "claude-opus-5-6"],
      ["claude-opus-5-5", "Opus 5.5", "claude-opus-5-5"],
      ["sonnet", "Sonnet 5.6", "claude-sonnet-5-6"],
      ["claude-sonnet-5-5", "Sonnet 5.5", "claude-sonnet-5-5"],
      ["haiku", "Haiku 5.5", "claude-haiku-5-5"],
    ];
    // Its CLI calls the moved aliases "Opus" and "Sonnet": each shows once, by the model it runs.
    const listing = on("2.1.354", [
      { id: "fable", label: "Fable", resolved: "claude-fable-5-2" },
      { id: "opus", label: "Opus", resolved: "claude-opus-5-6" },
      { id: "sonnet", label: "Sonnet", resolved: "claude-sonnet-5-6" },
      { id: "claude-opus-5-6", label: "Opus" },
    ]);
    expect(shown(listing)).toEqual(moved);
    // A computer that listed nothing goes by its CLI's version.
    expect(shown(on("2.1.354 (Claude Code)"))).toEqual(moved);
    // An older CLI runs the new models by their full ids.
    const older = [
      ["fable", "Fable 5.2", "claude-fable-5-2"],
      ["claude-opus-5-6", "Opus 5.6", "claude-opus-5-6"],
      ["opus", "Opus 5.5", "claude-opus-5-5"],
      ["claude-sonnet-5-6", "Sonnet 5.6", "claude-sonnet-5-6"],
      ["sonnet", "Sonnet 5.5", "claude-sonnet-5-5"],
      ["haiku", "Haiku 5.5", "claude-haiku-5-5"],
    ];
    expect(shown(on("2.1.325"))).toEqual(older);
    // Its own list wins over the version (a plan that keeps the aliases on 5.5).
    const kept = on("2.1.354", [
      { id: "opus", label: "Opus", resolved: "claude-opus-5-5" },
      { id: "sonnet", label: "Sonnet", resolved: "claude-sonnet-5-5" },
    ]);
    expect(shown(kept)).toEqual(older);
    // The chat header says the same, and a pinned 5.6 reads as such where the CLI doesn't list it.
    expect(brainModelLabel("claude_code", "opus", null, listing)).toBe("Opus 5.6");
    expect(brainModelLabel("claude_code", "opus", null, on("2.1.325"))).toBe("Opus 5.5");
    expect(brainModelLabel("claude_code", "claude-opus-5-5", null, listing)).toBe("Opus 5.5");
    expect(brainModelLabel("claude_code", "claude-opus-5-6", null, on("2.1.325"))).toBe("Opus 5.6");
    expect(normalizeBrainModel("claude_code", "claude-opus-5-6", null, listing)).toBe("opus");
    expect(normalizeBrainModel("claude_code", "claude-opus-5-5", null, listing)).toBe("claude-opus-5-5");
    // A model with no catalog row yet: named off its id, never by the family alone.
    expect(withListed(CLAUDE_CODE_MODELS, [{ id: "opus", label: "Opus", resolved: "claude-opus-9" }])[1]).toEqual({
      value: "opus",
      label: "Opus 9",
    });
    expect(withListed(CLAUDE_CODE_MODELS, [{ id: "claude-opus-9-1", label: "Opus" }]).at(-1)).toEqual({
      value: "claude-opus-9-1",
      label: "Opus 9.1",
    });
    // An alias already on a model newer than the family's newest row: no older full id listed above it.
    const ahead = shown(on("2.1.354", [{ id: "opus", label: "Opus", resolved: "claude-opus-9" }]));
    expect(ahead.slice(0, 3)).toEqual([
      ["fable", "Fable 5.2", "claude-fable-5-2"],
      ["opus", "Opus 9", null],
      ["claude-opus-5-5", "Opus 5.5", "claude-opus-5-5"],
    ]);
    expect(ahead.some(([value]) => value === "claude-opus-5-6")).toBe(false);
  });

  test("options: on Windows, Codex needs a runner that runs its turns there", () => {
    const reasons = (m: ReturnType<typeof mac>) =>
      brainOptions(m)
        .slice(1, 3)
        .map((o) => [o.kind, o.available, o.reason ?? null]);
    const executors = { claude: { version: "2" }, codex: { version: "codex-cli 0.170.0" }, detectedAt: "x" };
    // An older Windows runner refuses every Codex turn: "update the agentes.chat program", not "update Codex".
    expect(reasons(mac({ os: "windows", protocol: CODEX_WINDOWS_PROTOCOL - 1, executors }))).toEqual([
      ["claude_code", true, null],
      ["codex", false, "runner_old"],
    ]);
    expect(reasons(mac({ os: "windows", protocol: CODEX_WINDOWS_PROTOCOL, executors }))).toEqual([
      ["claude_code", true, null],
      ["codex", true, null],
    ]);
    expect(reasons(mac({ os: "darwin", protocol: CODEX_WINDOWS_PROTOCOL - 1, executors }))[1]).toEqual([
      "codex",
      true,
      null,
    ]);
  });

  test("options: on Windows, Codex says what holds its commands there before anyone picks it", () => {
    const codexOf = (
      sandbox: "mxc" | "unelevated" | "none" | undefined,
      patch: Record<string, unknown> = {},
      chat = false,
    ) =>
      brainOptions(
        mac({
          os: "windows",
          protocol: CODEX_UNELEVATED_PROTOCOL,
          executors: {
            claude: { version: "2" },
            codex: { version: "codex-cli 0.170.0", ...(sandbox ? { sandbox } : {}) },
            detectedAt: "x",
          },
          ...patch,
        }),
        { chat },
      ).find((o) => o.kind === "codex");
    // MXC, or not known yet: nothing new to say.
    for (const sandbox of ["mxc", undefined] as const) {
      expect(codexOf(sandbox)).toMatchObject({ available: true });
      expect(codexOf(sandbox)).not.toHaveProperty("reason");
      expect(codexOf(sandbox)).not.toHaveProperty("sandbox");
    }
    // Codex's own sandbox: it stays a choice, with its hint.
    expect(codexOf("unelevated")).toMatchObject({ available: true, sandbox: "partial" });
    expect(codexOf("unelevated")).not.toHaveProperty("reason");
    // Nothing could hold it: unavailable there, with its own reason, instead of failing in the chat.
    expect(codexOf("none")).toMatchObject({ available: false, reason: "windows_sandbox" });
    expect(codexOf("none")).not.toHaveProperty("sandbox");
    // Switched off there: that first (turning it on is the way out, and its runner checks only then).
    const off = { access: { folders: [], tools: { claude: true, codex: false, commands: true } } };
    expect(codexOf("none", off)).toMatchObject({ available: false, reason: "tool_off" });
    expect(codexOf("unelevated", off)).not.toHaveProperty("sandbox");
    // Only Windows reads it, and only for Codex.
    expect(codexOf("none", { os: "linux" })).toMatchObject({ available: true });
    expect(brainOptions(mac({ os: "windows", protocol: CODEX_UNELEVATED_PROTOCOL }))[1]).not.toHaveProperty("sandbox");
    // Turns that run no commands (the team's right hand): nothing for a sandbox to hold, so nothing to say either.
    for (const sandbox of ["unelevated", "none"] as const) {
      expect(codexOf(sandbox, {}, true)).toMatchObject({ available: true });
      expect(codexOf(sandbox, {}, true)).not.toHaveProperty("reason");
      expect(codexOf(sandbox, {}, true)).not.toHaveProperty("sandbox");
    }
  });

  test("options: on Windows OpenCode needs a runner that speaks ACP; a CLI that doesn't run on the computer's system says so", () => {
    const executors = {
      claude: { version: "2" },
      cursor: { version: "2026.11.01" },
      opencode: { version: "1.19.5" },
      grok: { version: "1.0.80" },
      antigravity: { version: "1.2.3" },
      detectedAt: "x",
    };
    const reasons = (m: ReturnType<typeof mac>) =>
      Object.fromEntries(
        brainOptions(m)
          .slice(3)
          .map((o) => [o.kind, o.reason ?? null]),
      );
    // An older Windows runner refuses every OpenCode turn, and runs Grok Build from `GROK_WINDOWS_PROTOCOL`, the
    // Antigravity CLI from `ANTIGRAVITY_WINDOWS_PROTOCOL` and Cursor from `CLI_COPIES_PROTOCOL` on (ADR 0228 §7); a Mac
    // runner before `ANTIGRAVITY_MAC_PROTOCOL` refuses Gemini.
    expect(reasons(mac({ os: "windows", protocol: OPENCODE_ACP_PROTOCOL - 1, executors }))).toEqual({
      cursor: "runner_old",
      opencode: "runner_old",
      grok: "runner_old",
      antigravity: "runner_old",
      devin: "runner_old",
    });
    expect(reasons(mac({ os: "windows", protocol: CLI_COPIES_PROTOCOL, executors }))).toEqual({
      cursor: null,
      opencode: null,
      grok: null,
      antigravity: null,
      devin: "runner_old",
    });
    // The Devin CLI's pin has no Windows build: there it doesn't run, installed or not (ADR 0253).
    const withDevin = { ...executors, devin: { version: "devin 3000.15.14 (abc)" } };
    expect(reasons(mac({ os: "windows", protocol: DEVIN_PROTOCOL, executors: withDevin })).devin).toBe("system");
    expect(reasons(mac({ os: "linux", protocol: DEVIN_PROTOCOL, executors: withDevin })).devin).toBeNull();
    expect(reasons(mac({ os: "windows", protocol: CLI_COPIES_PROTOCOL - 1, executors })).cursor).toBe("runner_old");
    expect(reasons(mac({ os: "windows", protocol: OPENCODE_ACP_PROTOCOL, executors })).opencode).toBeNull();
    expect(reasons(mac({ os: "windows", protocol: GROK_WINDOWS_PROTOCOL - 1, executors })).grok).toBe("runner_old");
    expect(reasons(mac({ os: "windows", protocol: GROK_WINDOWS_PROTOCOL, executors })).grok).toBeNull();
    expect(reasons(mac({ os: "windows", protocol: ANTIGRAVITY_WINDOWS_PROTOCOL - 1, executors })).antigravity).toBe(
      "runner_old",
    );
    expect(reasons(mac({ os: "windows", protocol: ANTIGRAVITY_WINDOWS_PROTOCOL, executors })).antigravity).toBeNull();
    expect(reasons(mac({ os: "darwin", protocol: OPENCODE_ACP_PROTOCOL - 1, executors }))).toEqual({
      cursor: null,
      opencode: null,
      grok: null,
      antigravity: "runner_old",
      devin: "runner_old",
    });
    expect(reasons(mac({ os: "darwin", protocol: ANTIGRAVITY_MAC_PROTOCOL, executors })).antigravity).toBeNull();
    expect(reasons(mac({ os: "linux", protocol: OPENCODE_ACP_PROTOCOL, executors }))).toEqual({
      cursor: null,
      opencode: null,
      grok: null,
      antigravity: null,
      devin: "runner_old",
    });
  });

  test("options: only what the computer has; why the rest can't be chosen", () => {
    const reasons = (m: ReturnType<typeof mac> | null) =>
      brainOptions(m).map((o) => [o.kind, o.available, o.reason ?? null]);
    expect(reasons(null)).toEqual([
      ["model", true, null],
      ["claude_code", false, "no_computer"],
      ["codex", false, "no_computer"],
      ["cursor", false, "no_computer"],
      ["opencode", false, "no_computer"],
      ["grok", false, "no_computer"],
      ["antigravity", false, "no_computer"],
      ["devin", false, "no_computer"],
    ]);
    expect(reasons(mac())).toEqual([
      ["model", true, null],
      ["claude_code", true, null],
      ["codex", false, "not_installed"],
      // Cursor needs runner protocol 36 (`CURSOR_PROTOCOL`).
      ["cursor", false, "runner_old"],
      // OpenCode needs runner protocol 39 (`OPENCODE_PROTOCOL`).
      ["opencode", false, "runner_old"],
      // Grok needs runner protocol 43 (`GROK_PROTOCOL`).
      ["grok", false, "runner_old"],
      // The Antigravity CLI needs runner protocol 44 (`ANTIGRAVITY_PROTOCOL`).
      ["antigravity", false, "runner_old"],
      // The Devin CLI needs runner protocol 89 (`DEVIN_PROTOCOL`).
      ["devin", false, "runner_old"],
    ]);
    expect(reasons(mac({ execAllowed: false }))[1]).toEqual(["claude_code", false, "exec_off"]);
    expect(reasons(mac({ protocol: MISSION_PROTOCOL - 1 }))[1]).toEqual(["claude_code", false, "runner_old"]);
    // A runner with missions (protocol 5–7) but without `brain.turn`: the engine would refuse every run.
    expect(reasons(mac({ protocol: BRAIN_PROTOCOL - 1 })).slice(1, 3)).toEqual([
      ["claude_code", false, "runner_old"],
      ["codex", false, "runner_old"],
    ]);
    expect(reasons(mac({ protocol: BRAIN_PROTOCOL }))[1]).toEqual(["claude_code", true, null]);
    // Its runner hasn't looked yet: nobody knows what's there, and it says that, never "not installed".
    const looking = reasons(mac({ executors: {} })).slice(1, 3);
    expect(looking).toEqual([
      ["claude_code", true, null],
      ["codex", false, "not_reported"],
    ]);
    // Codex counts at its floor or newer, and when its line has no version in it; below, it needs an update.
    for (const version of ["codex-cli 0.164.0", "codex-cli 0.170.0", ""]) {
      expect(reasons(mac({ executors: { codex: { version }, detectedAt: "x" } })).slice(1, 3)).toEqual([
        ["claude_code", false, "not_installed"],
        ["codex", true, null],
      ]);
    }
    expect(reasons(mac({ executors: { codex: { version: "codex-cli 0.163.0" }, detectedAt: "x" } }))[2]).toEqual([
      "codex",
      false,
      "cli_outdated",
    ]);
    const oldClaude = mac({ executors: { claude: { version: "2.1.205 (Claude Code)" }, detectedAt: "x" } });
    expect(brainOptions(oldClaude).find((o) => o.kind === "claude_code")).toMatchObject({
      available: false,
      reason: "cli_outdated",
      outdated: { version: "2.1.205", min: "2.1.206", command: "claude update" },
    });
    // There and failing to start: said as that, never "not installed".
    const broken = mac({ executors: { codex: { version: "0.170.0" }, broken: { claude: "boom" }, detectedAt: "x" } });
    expect(reasons(broken).slice(1, 3)).toEqual([
      ["claude_code", false, "cant_start"],
      ["codex", true, null],
    ]);
    const both = mac({ executors: { claude: { version: "2" }, codex: { version: "0.170.0" }, detectedAt: "x" } });
    expect(
      brainOptions(both).every(
        (o) => o.available || ["cursor", "opencode", "grok", "antigravity", "devin"].includes(o.kind),
      ),
    ).toBe(true);
    // Installed but turned off in the app's Tools: says so (not "not installed"); turned on, available.
    const off = mac({ ...both, access: { tools: { claude: false, codex: true } } });
    expect(reasons(off).slice(1, 3)).toEqual([
      ["claude_code", false, "tool_off"],
      ["codex", true, null],
    ]);
    // Not installed stays "not_installed" even when its toggle is off in the app's Tools.
    const uninstalledOff = mac({
      ...both,
      protocol: OPENCODE_ACP_PROTOCOL,
      executors: { detectedAt: "2026-01-01T00:00:00Z" },
      access: { tools: { claude: false, codex: false, opencode: false, cursor: false } },
    });
    expect(reasons(uninstalledOff).slice(1, 3)).toEqual([
      ["claude_code", false, "not_installed"],
      ["codex", false, "not_installed"],
    ]);
    expect(brainOptions(uninstalledOff).find((o) => o.kind === "opencode")?.reason).toBe("not_installed");
    expect(brainOptions(uninstalledOff).find((o) => o.kind === "cursor")?.reason).toBe("not_installed");
    expect(reasons(mac({ access: { tools: { claude: true } } }))[1]).toEqual(["claude_code", true, null]);
    // Commands off (the app's default for a new workspace) with Claude Code on: the plan still thinks there, as the
    // runner runs it; "no permission to run programs" is only for a runner that reports no tools.
    const commandsOff = mac({
      ...both,
      execAllowed: false,
      access: { tools: { claude: true, codex: true, commands: false } },
    });
    expect(reasons(commandsOff).slice(1, 3)).toEqual([
      ["claude_code", true, null],
      ["codex", true, null],
    ]);
  });
});

/*
 * ADR 0059 §2–3 and §5: a plan thinks only for its owner's agents, one
 * account per agent, and an agent on a plan answers only its owner until the
 * owner turns on "Atende outras pessoas".
 */
let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

const ANAS = "0193dddd-0000-4000-8000-0000000000a1";
const BIAS = "0193dddd-0000-4000-8000-0000000000b1";
const MINIS = "0193dddd-0000-4000-8000-0000000000c1";

/** Ana's computer, with Claude Code on it, and her agent Dev there on the API; Bia a member, Caio an admin. */
async function world() {
  const fx = await setup();
  f = fx;
  const paired = await pairMachine({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, {
    name: "mac",
    protocol: ACCOUNTS_PROTOCOL,
    exec: true,
  });
  const machineId = paired.machineId;
  await fx.db
    .update(schema.machines)
    .set({ executors: { claude: { version: "2.1.304", loggedIn: true }, detectedAt: new Date().toISOString() } })
    .where(eq(schema.machines.id, machineId));
  await fx.db.update(schema.agents).set({ machineId }).where(eq(schema.agents.id, fx.agent.id));
  const bia = await addMember(fx.db, fx.org.id, "member", "bia");
  const caio = await addMember(fx.db, fx.org.id, "admin", "caio");
  const account = (id: string, createdBy: string) =>
    fx.db
      .insert(schema.machineAccounts)
      .values({ id, orgId: fx.org.id, machineId, kind: "claude_code", label: id, status: "active", createdBy });
  const row = async (id = fx.agent.id) => {
    const [r] = await fx.db.select().from(schema.agents).where(eq(schema.agents.id, id));
    if (!r) throw new Error("no agent");
    return r;
  };
  const audits = (action: string) => fx.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, action));
  /** Dan edits every agent ("Editar qualquer agente") but may not use other people's plans. */
  const editor = async () => {
    const dan = await addMember(fx.db, fx.org.id, "member", "dan");
    const [role] = await fx.db
      .insert(schema.orgRoles)
      .values({ orgId: fx.org.id, name: "Editores", permissions: ["manage_agents"] })
      .returning();
    if (!role) throw new Error("no role");
    await fx.db.insert(schema.organizationMemberRoles).values({ orgId: fx.org.id, userId: dan.id, roleId: role.id });
    return dan;
  };
  return { fx, deps: { db: fx.db }, machineId, bia, caio, account, row, audits, editor };
}

describe("Criar agente: what a new agent could think with", () => {
  test("admins see every computer with what it offers; a member the server's own and theirs, never someone else's", async () => {
    const { fx, deps, machineId, bia, caio } = await world();
    const [mine] = await newAgentBrainMachines(deps, caio.id, fx.org.id);
    expect(mine).toMatchObject({ machineId, name: "mac" });
    expect(mine?.options.find((o) => o.kind === "claude_code")?.available).toBe(true);
    expect(mine?.options.find((o) => o.kind === "codex")).toMatchObject({ available: false, reason: "not_installed" });
    // Ana's Mac is hers: Bia's new agent can't live there.
    expect(await newAgentBrainMachines(deps, bia.id, fx.org.id)).toEqual([]);
    // The server's own computer is recorded as its owner's, yet it is the workspace's: Bia's agent may live there.
    await fx.db.update(schema.machines).set({ kind: "host" }).where(eq(schema.machines.id, machineId));
    expect((await newAgentBrainMachines(deps, bia.id, fx.org.id)).map((m) => m.machineId)).toEqual([machineId]);
    await everyoneWithout(fx.db, fx.org.id, "create_agents");
    await expect(newAgentBrainMachines(deps, bia.id, fx.org.id)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("context window (Configuração avançada)", () => {
  test("any brain keeps a limit from CONTEXT_LIMITS through a switch; anything else is refused; audited", async () => {
    const { fx, deps, row, audits } = await world();
    const onApi = await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { contextTokens: 400_000 });
    expect(onApi).toMatchObject({ brain: "model", contextTokens: 400_000 });
    expect(await row()).toMatchObject({ contextTokens: 400_000 });
    expect((await audits("agent.brain")).at(-1)?.details).toMatchObject({
      from: { contextTokens: null },
      to: { contextTokens: 400_000 },
    });
    // It is the agent's, not the brain's: a switch keeps it, and so does a change that leaves it out.
    const onPlan = await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { brain: "claude_code" });
    expect(onPlan).toMatchObject({ brain: "claude_code", contextTokens: 400_000 });
    expect((await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { model: "opus" })).contextTokens).toBe(
      400_000,
    );
    for (const bad of [300_000, "400000", -1, 2_000_000]) {
      await expect(
        setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { contextTokens: bad }),
      ).rejects.toBeInstanceOf(ValidationError);
    }
    // Null: the model's own window again.
    expect(
      (await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { contextTokens: null })).contextTokens,
    ).toBe(null);
    expect(await row()).toMatchObject({ contextTokens: null });
  });

  test("an agent with an older context cap reports it until the owner clears it", async () => {
    const { fx, deps, row } = await world();
    await fx.db.update(schema.agents).set({ contextTokens: 120_000 }).where(eq(schema.agents.id, fx.agent.id));
    expect((await getAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id)).contextTokens).toBe(120_000);
    await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { contextTokens: null });
    expect((await row())?.contextTokens).toBeNull();
  });

  test("turns on a coding plan stay within the listed levels and window, keeping the program's Auto limit", () => {
    const turn = { account: { id: "a", label: "Go", status: "active" as const, provider: "opencode" }, model: "flash" };
    try {
      learnPlanModels({
        opencode: [{ id: "flash", label: "Flash", efforts: ["low", "high", "max"], contextWindow: 400_000 }],
      });
      expect(accountFields(undefined, { ...turn, effort: "medium" })).toEqual({ account: "a", effort: "high" });
      expect(accountFields(undefined, { ...turn, effort: "max" })).toEqual({ account: "a", effort: "max" });
      expect(accountFields(undefined, turn)).toEqual({ account: "a" });
      expect(contextFields(undefined, turn, "claude_code")).toEqual({ contextTokens: 200_000 });
      expect(contextFields(undefined, { ...turn, contextTokens: 1_000_000 }, "claude_code")).toEqual({
        contextTokens: 400_000,
      });
    } finally {
      learnPlanModels({ opencode: CODING_PLANS.opencode.claudeCode.models });
    }
  });

  test("a computer turn carries it only to a runner that knows it (protocol 28)", () => {
    const chosen = { contextTokens: 1_000_000 };
    for (const kind of ["claude_code", "codex", "cursor"]) {
      expect(contextFields(CONTEXT_LIMIT_PROTOCOL, chosen, kind)).toEqual(chosen);
      expect(contextFields(CONTEXT_LIMIT_PROTOCOL - 1, chosen, kind)).toEqual({});
    }
    // "Automático": Claude Code and Codex summarise at 200K; programs that take no limit get none.
    expect(contextFields(CONTEXT_LIMIT_PROTOCOL, {}, "claude_code")).toEqual({ contextTokens: 200_000 });
    expect(contextFields(CONTEXT_LIMIT_PROTOCOL, {}, "codex")).toEqual({ contextTokens: 200_000 });
    expect(contextFields(undefined, {}, "codex")).toEqual({ contextTokens: 200_000 });
    expect(contextFields(CONTEXT_LIMIT_PROTOCOL, {}, "cursor")).toEqual({});
    expect(contextFields(CONTEXT_LIMIT_PROTOCOL, {}, "antigravity")).toEqual({});
    // An older runner never sees it: it keeps compacting at the model's window.
    expect(contextFields(CONTEXT_LIMIT_PROTOCOL - 1, {}, "claude_code")).toEqual({});
  });

  test("each model choice says its window: which limits are worth offering with it", () => {
    expect(brainModelOptions("claude_code").find((o) => o.value === "opus")?.contextWindow).toBe(1_000_000);
    // A coding plan's models are listed from its catalog by the apps, which read the window off the id (`[1m]`).
    expect(planOf("minimax")?.claudeCode.models.every((m) => m.id.endsWith("[1m]"))).toBe(true);
  });
});

describe("Velocidade (ADR 0149)", () => {
  const fastAgent = { brain: "codex", brainSpeed: "fast", builtin: null };
  const onPlan = { kind: "codex" as const, model: "gpt-6.1-sol" };
  const conversation = { background: false, workId: null };

  test("a conversation's turn of an agent set to it, with a model and sign-in that have it", () => {
    expect(brainSpeedFor(fastAgent, onPlan, conversation, false)).toBe("fast");
    expect(brainSpeedFor(fastAgent, { kind: "codex" }, conversation, false)).toBe("fast");
    expect(brainSpeedFor({ ...fastAgent, brainSpeed: "standard" }, onPlan, conversation, false)).toBeUndefined();
  });

  test("never a routine, long work or a mission: nobody is waiting", () => {
    expect(brainSpeedFor(fastAgent, onPlan, conversation, true)).toBeUndefined();
    expect(brainSpeedFor(fastAgent, onPlan, { ...conversation, background: true }, false)).toBeUndefined();
    expect(brainSpeedFor(fastAgent, onPlan, { ...conversation, workId: "work" }, false)).toBeUndefined();
    expect(brainSpeedFor(fastAgent, { ...onPlan, missionId: "mission" }, conversation, false)).toBeUndefined();
  });

  test("never where it doesn't apply: another model, sign-in or brain, a mission's other brain, the right hand", () => {
    expect(brainSpeedFor(fastAgent, { kind: "codex", model: "gpt-5.5" }, conversation, false)).toBeUndefined();
    const keyAccount = { id: "a", label: "Key", status: "active" as const, provider: "zai" };
    expect(brainSpeedFor(fastAgent, { ...onPlan, account: keyAccount }, conversation, false)).toBeUndefined();
    const onClaude = { ...fastAgent, brain: "claude_code" };
    expect(brainSpeedFor(onClaude, { kind: "claude_code", model: "opus" }, conversation, false)).toBeUndefined();
    expect(brainSpeedFor(onClaude, onPlan, conversation, false)).toBeUndefined();
    expect(brainSpeedFor({ ...fastAgent, builtin: "right_hand" }, onPlan, conversation, false)).toBeUndefined();
  });

  test("it travels only to a runner that knows it (protocol 46)", () => {
    expect(speedFields(SPEED_PROTOCOL, { speed: "fast" })).toEqual({ speed: "fast" });
    expect(speedFields(SPEED_PROTOCOL - 1, { speed: "fast" })).toEqual({});
    expect(speedFields(SPEED_PROTOCOL, {})).toEqual({});
  });

  test("saved with the same permission as the effort, audited, kept through a switch; anything else is refused", async () => {
    const { fx, deps, bia, row, audits } = await world();
    await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { brain: "claude_code" });
    expect(await row()).toMatchObject({ brainSpeed: "standard" });
    const saved = await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { speed: "fast" });
    expect(saved.speed).toBe("fast");
    expect((await audits("agent.brain")).at(-1)?.details).toMatchObject({
      from: { speed: "standard" },
      to: { speed: "fast" },
    });
    await expect(setAgentBrain(deps, bia.id, fx.org.id, fx.agent.id, { speed: "standard" })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(setAgentBrain(deps, bia.id, fx.org.id, fx.agent.id, { effort: "low" })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { speed: "turbo" })).rejects.toBeInstanceOf(
      ValidationError,
    );
    // A move to what doesn't take it leaves the choice there for when it comes back.
    expect((await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { brain: "model" })).speed).toBe("fast");
    expect(await row()).toMatchObject({ brain: "model", brainSpeed: "fast" });
  });
});

describe("a plan answers its owner until it answers other people (Atende outras pessoas)", () => {
  test("onto a plan it answers only its owner; turning it on asks nothing and is audited as who may talk to it", async () => {
    const { fx, deps, bia, caio, row, audits } = await world();
    const some = { mode: "people" as const, userIds: [bia.id], consultable: true };
    await setAgentAudience(fx.db, fx.owner.id, fx.org.id, fx.agent.id, some);
    const onPlan = await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { brain: "claude_code" });
    expect(onPlan).toMatchObject({ brain: "claude_code", onlyOwner: true, canUsePlans: true, ownSignIn: true });
    // The people it answered wait for it to be let out again.
    expect(await row()).toMatchObject({ audienceMode: "owner", audienceUserIds: [bia.id] });
    const changes = async () => (await audits("agent.audience_changed")).map((a) => a.details);
    expect((await changes()).at(-1)).toEqual({
      from: { mode: "people", userIds: [bia.id], roleIds: [], consultable: true },
      to: { mode: "owner", userIds: [], roleIds: [], consultable: true },
      planOwner: fx.owner.id,
    });

    // On, it replies to whoever its "who can talk" list lets in: Bia, not the whole workspace.
    const brainAudits = (await audits("agent.brain")).length;
    const shared = await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { onlyOwner: false });
    expect(shared.onlyOwner).toBe(false);
    expect(await row()).toMatchObject({ audienceMode: "people", audienceUserIds: [bia.id] });
    expect((await changes()).at(-1)).toEqual({
      from: { mode: "owner", userIds: [bia.id], roleIds: [], consultable: true },
      to: { mode: "people", userIds: [bia.id], roleIds: [], consultable: true },
      planOwner: fx.owner.id,
    });
    // Nothing about what it thinks with changed: no brain entry for it.
    expect(await audits("agent.brain")).toHaveLength(brainAudits);
    // Other changes keep it on, and off brings back only its owner.
    expect(await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { model: "opus" })).toMatchObject({
      onlyOwner: false,
    });
    expect((await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { onlyOwner: true })).onlyOwner).toBe(true);
    expect(await row()).toMatchObject({ audienceMode: "owner", audienceUserIds: [bia.id] });
    expect((await changes()).at(-1)).toEqual({
      from: { mode: "people", userIds: [bia.id], roleIds: [], consultable: true },
      to: { mode: "owner", userIds: [], roleIds: [], consultable: true },
      planOwner: fx.owner.id,
    });
    // Off and on again never widens it: still Bia alone.
    await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { onlyOwner: false });
    const again = await row();
    expect(again).toMatchObject({ audienceMode: "people", audienceUserIds: [bia.id] });
    expect([canTalkTo(again, bia.id, NO_PERSON), canTalkTo(again, caio.id, NO_PERSON)]).toEqual([true, false]);
  });

  test("moved onto a plan with it on, an agent keeps its list as it was: nothing widens, nothing to record", async () => {
    const { fx, deps, bia, caio, row, audits } = await world();
    await setAgentAudience(fx.db, fx.owner.id, fx.org.id, fx.agent.id, { mode: "people", userIds: [bia.id] });
    const changes = (await audits("agent.audience_changed")).length;
    const moved = await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, {
      brain: "claude_code",
      onlyOwner: false,
    });
    expect(moved).toMatchObject({ brain: "claude_code", onlyOwner: false });
    const after = await row();
    expect(after).toMatchObject({ audienceMode: "people", audienceUserIds: [bia.id] });
    expect([canTalkTo(after, bia.id, NO_PERSON), canTalkTo(after, caio.id, NO_PERSON)]).toEqual([true, false]);
    expect(await audits("agent.audience_changed")).toHaveLength(changes);
  });

  test("restricted with nobody picked yet stays restricted when it answers other people: never everyone", async () => {
    const { fx, deps, bia, row } = await world();
    await setAgentAudience(fx.db, fx.owner.id, fx.org.id, fx.agent.id, { mode: "people", userIds: [] });
    // Moved onto a plan with "Atende outras pessoas" on (a sign-in for a new agent): its owner alone, as before.
    await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { brain: "claude_code", onlyOwner: false });
    const moved = await row();
    expect(moved).toMatchObject({ audienceMode: "people", audienceUserIds: [] });
    expect([canTalkTo(moved, fx.owner.id, NO_PERSON), canTalkTo(moved, bia.id, NO_PERSON)]).toEqual([true, false]);
    await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { onlyOwner: false });
    expect(await row()).toMatchObject({ audienceMode: "people", audienceUserIds: [] });
  });

  test("restricted with nobody picked yet keeps its mode through the move onto a plan, and after", async () => {
    const { fx, deps, row } = await world();
    await setAgentAudience(fx.db, fx.owner.id, fx.org.id, fx.agent.id, { mode: "people", userIds: [] });
    await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { brain: "claude_code" });
    expect(await row()).toMatchObject({ audienceMode: "people", audienceUserIds: [] });
    // A remembered "only me" changes nothing: it already answers its owner alone.
    await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { onlyOwner: true });
    expect(await row()).toMatchObject({ audienceMode: "people", audienceUserIds: [] });
    await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { onlyOwner: false });
    expect(await row()).toMatchObject({ audienceMode: "people", audienceUserIds: [] });
  });

  test("its owner or an admin lets more people in and keeps them out, on a plan too; a member can't touch it", async () => {
    const { fx, deps, bia, caio, row } = await world();
    await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { brain: "claude_code" });
    expect(await getAgentBrain(deps, caio.id, fx.org.id, fx.agent.id)).toMatchObject({
      onlyOwner: true,
      canUsePlans: false,
    });
    const member = await setAgentBrain(deps, bia.id, fx.org.id, fx.agent.id, { onlyOwner: false }).catch((e) => e);
    expect(member).toBeInstanceOf(ForbiddenError);
    // With no "who can talk" list, on means everyone.
    expect((await setAgentBrain(deps, caio.id, fx.org.id, fx.agent.id, { onlyOwner: false })).onlyOwner).toBe(false);
    expect(await row()).toMatchObject({ audienceMode: "everyone", audienceUserIds: [] });
    expect((await setAgentBrain(deps, caio.id, fx.org.id, fx.agent.id, { onlyOwner: true })).onlyOwner).toBe(true);
    expect((await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { onlyOwner: false })).onlyOwner).toBe(
      false,
    );
  });

  test("from one plan to another kind of plan it keeps answering whoever its owner let in", async () => {
    const { fx, deps, machineId, bia, caio, row, audits } = await world();
    await fx.db
      .update(schema.machines)
      .set({
        executors: {
          claude: { version: "2.1.304", loggedIn: true },
          codex: { version: "0.170.0" },
          detectedAt: new Date().toISOString(),
        },
      })
      .where(eq(schema.machines.id, machineId));
    await setAgentAudience(fx.db, fx.owner.id, fx.org.id, fx.agent.id, { mode: "people", userIds: [bia.id] });
    await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { brain: "claude_code", onlyOwner: false });
    const changes = (await audits("agent.audience_changed")).length;
    // Another model on the same plan, then another plan: neither is a move onto a plan.
    await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { brain: "claude_code", model: "opus" });
    const moved = await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { brain: "codex" });
    expect(moved).toMatchObject({ brain: "codex", onlyOwner: false });
    const after = await row();
    expect(after).toMatchObject({ audienceMode: "people", audienceUserIds: [bia.id] });
    expect([canTalkTo(after, bia.id, NO_PERSON), canTalkTo(after, caio.id, NO_PERSON)]).toEqual([true, false]);
    expect(await audits("agent.audience_changed")).toHaveLength(changes);
    // One that answered only its owner still does on the other plan.
    await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { onlyOwner: true });
    expect((await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { brain: "claude_code" })).onlyOwner).toBe(
      true,
    );
  });

  test("back on the API it still answers only its owner; letting it out brings back whoever it answered", async () => {
    const { fx, deps, bia, caio, row } = await world();
    await setAgentAudience(fx.db, fx.owner.id, fx.org.id, fx.agent.id, { mode: "people", userIds: [bia.id] });
    await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { brain: "claude_code" });
    expect((await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { brain: "model" })).onlyOwner).toBe(true);
    // No plan any more: an admin may let them in.
    await setAgentBrain(deps, caio.id, fx.org.id, fx.agent.id, { onlyOwner: false });
    expect(await row()).toMatchObject({ audienceMode: "people", audienceUserIds: [bia.id] });
  });
});

describe("a plan thinks only for its owner's agents, one account each", () => {
  test("the agent's owner's accounts only, picked by its owner or an admin; another agent's with moveAccount, unless for all", async () => {
    const { fx, deps, machineId, bia, caio, account, row, audits, editor } = await world();
    await account(ANAS, fx.owner.id);
    await account(BIAS, bia.id);
    const [theo] = await fx.db
      .insert(schema.agents)
      .values({
        orgId: fx.org.id,
        name: "Theo",
        handle: "theo",
        model: "claude-sonnet-5-5",
        ownerUserId: fx.owner.id,
        machineId,
        brain: "claude_code",
        brainAccountId: ANAS,
      })
      .returning();
    if (!theo) throw new Error("no agent");
    // Bia keeps hers to herself ("Só eu", ADR 0059 §3): Dev's page lists Ana's account, never Bia's.
    await fx.db
      .update(schema.machineAccounts)
      .set({ serves: "owner", useMode: "owner" })
      .where(eq(schema.machineAccounts.id, BIAS));
    const dan = await editor();
    const seen = await getAgentBrain(deps, dan.id, fx.org.id, fx.agent.id);
    expect(seen.accounts.map((a) => a.id)).toEqual([ANAS]);
    expect(seen.canUseOthersPlans).toBe(true);
    // Bia's plan thinks only for Bia's agents: nobody gives it to Dev.
    const theirs = await setAgentBrain(deps, dan.id, fx.org.id, fx.agent.id, {
      brain: "claude_code",
      account: BIAS,
    }).catch((e) => e);
    expect(theirs).toBeInstanceOf(ForbiddenError);
    expect(theirs.code).toBe("account.not_owner");
    // An older app still sends the removed switches: ignored, from an admin too, and nothing stored changes.
    const agentRow = async () => (await fx.db.select().from(schema.agents).where(eq(schema.agents.id, fx.agent.id)))[0];
    const stored = await agentRow();
    const ignored = await setAgentBrain(deps, caio.id, fx.org.id, fx.agent.id, { extraUsage: false, fallback: false });
    expect(ignored).toMatchObject({ fallback: false, extraUsage: true });
    expect(await agentRow()).toEqual(stored);
    const taken = await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, {
      brain: "claude_code",
      account: ANAS,
    }).catch((e) => e);
    expect(taken).toBeInstanceOf(ConflictError);
    expect(taken).toMatchObject({ code: "account.in_use", params: { agent: "Theo", agentId: theo.id } });

    // An admin picks among Ana's own, as she would.
    const moved = await setAgentBrain(deps, caio.id, fx.org.id, fx.agent.id, {
      brain: "claude_code",
      account: ANAS,
      moveAccount: true,
    });
    expect(moved.account).toBe(ANAS);
    // Theo goes back to the computer's own sign-in, Ana's like Theo.
    expect(await row(theo.id)).toMatchObject({ brainAccountId: null, brain: "claude_code" });
    expect((await audits("account.moved"))[0]?.details).toEqual({ from: theo.id, to: fx.agent.id });
    // Theo can't take it back without moving it: a login made for one agent thinks for one.
    const back = await setAgentBrain(deps, fx.owner.id, fx.org.id, theo.id, { account: ANAS }).catch((e) => e);
    expect(back).toMatchObject({ code: "account.in_use", params: { agentId: fx.agent.id } });

    // One the runner made for all of Ana's agents there thinks for both, with no move.
    await fx.db.update(schema.machineAccounts).set({ shared: true }).where(eq(schema.machineAccounts.id, ANAS));
    const both = await setAgentBrain(deps, fx.owner.id, fx.org.id, theo.id, { account: ANAS });
    expect(both.accounts.find((a) => a.id === ANAS)?.usedBy.sort()).toEqual(["Dev", "Theo"]);
    expect(await row(fx.agent.id)).toMatchObject({ brainAccountId: ANAS });
    expect(await audits("account.moved")).toHaveLength(1);
  });

  test("an agent a role answers for, or nobody: whoever holds the role and the admins give it a plan", async () => {
    const { fx, deps, machineId, bia, caio, account, row } = await world();
    await account(ANAS, fx.owner.id);
    const [role] = await fx.db.insert(schema.orgRoles).values({ orgId: fx.org.id, name: "Suporte" }).returning();
    if (!role) throw new Error("no role");
    await fx.db.insert(schema.organizationMemberRoles).values({ orgId: fx.org.id, userId: bia.id, roleId: role.id });
    await fx.db
      .update(schema.agents)
      .set({ ownerUserId: null, ownerRoleId: role.id })
      .where(eq(schema.agents.id, fx.agent.id));
    // Bia holds the role: the agent is hers to give a plan, as one she owns alone.
    expect((await getAgentBrain(deps, bia.id, fx.org.id, fx.agent.id)).canUsePlans).toBe(true);
    await setAgentBrain(deps, bia.id, fx.org.id, fx.agent.id, { brain: "claude_code", account: ANAS });
    expect(await row()).toMatchObject({ brain: "claude_code", brainAccountId: ANAS });
    // Its turns think with it too (no run waits forever on `plan_not_owner`): a plan everyone uses, else one that
    // serves someone holding the role.
    const agent = await row();
    expect(await planIsOwners(fx.db, agent, machineId, { id: ANAS })).toBe(true);
    const anas = eq(schema.machineAccounts.id, ANAS);
    await fx.db.update(schema.machineAccounts).set({ useMode: "owner" }).where(anas);
    expect(await planIsOwners(fx.db, agent, machineId, { id: ANAS })).toBe(false);
    const anaInRole = { orgId: fx.org.id, userId: fx.owner.id, roleId: role.id };
    await fx.db.insert(schema.organizationMemberRoles).values(anaInRole);
    expect(await planIsOwners(fx.db, agent, machineId, { id: ANAS })).toBe(true);
    // The computer's own sign-in thinks for it while its pairer (Ana) holds the role.
    expect(await planIsOwners(fx.db, agent, machineId, undefined)).toBe(true);
    await fx.db
      .delete(schema.organizationMemberRoles)
      .where(
        and(eq(schema.organizationMemberRoles.userId, fx.owner.id), eq(schema.organizationMemberRoles.roleId, role.id)),
      );
    expect(await planIsOwners(fx.db, agent, machineId, undefined)).toBe(false);
    await fx.db.update(schema.machineAccounts).set({ useMode: "everyone" }).where(anas);
    // An admin who doesn't hold it chooses too, their own plans included, and so on an agent nobody answers for.
    expect((await getAgentBrain(deps, caio.id, fx.org.id, fx.agent.id)).canUsePlans).toBe(true);
    await setAgentBrain(deps, caio.id, fx.org.id, fx.agent.id, { brain: "model" });
    await setAgentBrain(deps, caio.id, fx.org.id, fx.agent.id, { brain: "claude_code", account: ANAS });
    expect(await row()).toMatchObject({ brainAccountId: ANAS });
    await fx.db
      .update(schema.agents)
      .set({ ownerRoleId: null, brain: "model", brainAccountId: null })
      .where(eq(schema.agents.id, fx.agent.id));
    expect((await getAgentBrain(deps, caio.id, fx.org.id, fx.agent.id)).canUsePlans).toBe(true);
    await setAgentBrain(deps, caio.id, fx.org.id, fx.agent.id, { brain: "claude_code", account: ANAS });
    expect(await row()).toMatchObject({ brainAccountId: ANAS });
  });

  test("the computer's own sign-in: only for its pairer's agents; an account that goes sends the others to the API", async () => {
    const { fx, deps, bia, caio, account, row } = await world();
    await account(BIAS, bia.id);
    await fx.db
      .update(schema.agents)
      .set({ ownerUserId: bia.id, brain: "claude_code", brainAccountId: BIAS })
      .where(eq(schema.agents.id, fx.agent.id));
    expect(await getAgentBrain(deps, bia.id, fx.org.id, fx.agent.id)).toMatchObject({
      canUsePlans: true,
      ownSignIn: false,
      canManageAccounts: false,
    });
    const own = await setAgentBrain(deps, bia.id, fx.org.id, fx.agent.id, { account: null }).catch((e) => e);
    expect(own).toBeInstanceOf(ForbiddenError);
    expect(own.code).toBe("account.not_owner");
    const admin = await setAgentBrain(deps, caio.id, fx.org.id, fx.agent.id, { account: null }).catch((e) => e);
    expect(admin.code).toBe("account.not_owner");
    // Her account goes: the computer's own sign-in is Ana's, so Bia's agent goes back to the API.
    expect(await releaseAgents(fx.db, fx.org.id, [BIAS])).toEqual([fx.agent.id]);
    expect(await row()).toMatchObject({ brain: "model", brainAccountId: null });
  });

  test("account-only brains (antigravity, grok) reject account: null or missing account on switch", async () => {
    const { fx, deps, machineId, row } = await world();
    await fx.db
      .update(schema.machines)
      .set({
        os: "linux",
        protocol: ANTIGRAVITY_MAC_PROTOCOL,
        executors: {
          claude: { version: "2.1.0" },
          antigravity: { version: "1.5.13" },
          grok: { version: "1.0.89" },
          detectedAt: "2026-11-20",
        },
      })
      .where(eq(schema.machines.id, machineId));
    const GEMINI = "0193eeee-0000-7000-8000-000000000099";
    await fx.db.insert(schema.machineAccounts).values({
      id: GEMINI,
      orgId: fx.org.id,
      machineId,
      kind: "antigravity",
      label: "Gemini",
      status: "active",
      shared: true,
      createdBy: fx.owner.id,
    });
    // Explicit account: null is rejected even for the computer's pairer.
    const explicitNull = await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, {
      brain: "antigravity",
      account: null,
    }).catch((e) => e);
    expect(explicitNull).toBeInstanceOf(ValidationError);
    expect(explicitNull.code).toBe("account.invalid");
    // Switching onto antigravity/grok without passing an account is also rejected.
    const omitted = await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, {
      brain: "antigravity",
    }).catch((e) => e);
    expect(omitted).toBeInstanceOf(ValidationError);
    expect(omitted.code).toBe("account.invalid");
    const grokNull = await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, {
      brain: "grok",
      account: null,
    }).catch((e) => e);
    expect(grokNull).toBeInstanceOf(ValidationError);
    expect(grokNull.code).toBe("account.invalid");
    // With a connected account, saving succeeds; clearing back to null afterward is rejected.
    const saved = await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, {
      brain: "antigravity",
      account: GEMINI,
    });
    expect(saved).toMatchObject({ brain: "antigravity", account: GEMINI });
    expect(await row()).toMatchObject({ brain: "antigravity", brainAccountId: GEMINI });
    const cleared = await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { account: null }).catch((e) => e);
    expect(cleared).toBeInstanceOf(ValidationError);
    expect(cleared.code).toBe("account.invalid");
    // Even if an agent row already has brain='antigravity' and brainAccountId=null, saving only model/effort without
    // an account must still be rejected instead of keeping brainAccountId=null.
    await fx.db
      .update(schema.agents)
      .set({ brain: "antigravity", brainAccountId: null })
      .where(eq(schema.agents.id, fx.agent.id));
    const modelOnly = await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, {
      brain: "antigravity",
      model: "gemini-4-neon-high",
    }).catch((e) => e);
    expect(modelOnly).toBeInstanceOf(ValidationError);
    expect(modelOnly.code).toBe("account.invalid");
  });

  test("an account-only brain's account goes: its agent goes to the API, even on its owner's own computer", async () => {
    const { fx, account, row } = await world();
    await account(ANAS, fx.owner.id);
    await fx.db.update(schema.machineAccounts).set({ kind: "grok" }).where(eq(schema.machineAccounts.id, ANAS));
    await fx.db
      .update(schema.agents)
      .set({ brain: "grok", brainAccountId: ANAS })
      .where(eq(schema.agents.id, fx.agent.id));
    expect(await releaseAgents(fx.db, fx.org.id, [ANAS])).toEqual([fx.agent.id]);
    expect(await row()).toMatchObject({ brain: "model", brainAccountId: null });
  });

  test("a new owner who doesn't own the plan sends the agent to the API (audited); one who does answers alone", async () => {
    const { fx, bia, account, row, audits } = await world();
    await account(ANAS, fx.owner.id);
    await fx.db
      .update(schema.agents)
      .set({ brain: "claude_code", brainAccountId: ANAS })
      .where(eq(schema.agents.id, fx.agent.id));
    await updateAgent(fx.db, fx.owner.id, fx.org.id, fx.agent.id, { ownerUserId: bia.id });
    expect(await row()).toMatchObject({ ownerUserId: bia.id, brain: "model", brainAccountId: null });
    expect((await audits("agent.brain")).at(-1)?.details).toMatchObject({
      to: { brain: "model", account: null },
      reason: "owner_changed",
    });
    // On the computer's own sign-in (Ana's), shared by someone else: Ana takes it over and answers alone.
    await fx.db
      .update(schema.agents)
      .set({ brain: "claude_code", audienceMode: "everyone" })
      .where(eq(schema.agents.id, fx.agent.id));
    await updateAgent(fx.db, fx.owner.id, fx.org.id, fx.agent.id, { ownerUserId: fx.owner.id });
    expect(await row()).toMatchObject({ brain: "claude_code", audienceMode: "owner" });
    // Restricted with nobody picked already answers its owner alone: the handover keeps it restricted.
    await fx.db
      .update(schema.agents)
      .set({ ownerUserId: bia.id, audienceMode: "people", audienceUserIds: [] })
      .where(eq(schema.agents.id, fx.agent.id));
    await updateAgent(fx.db, fx.owner.id, fx.org.id, fx.agent.id, { ownerUserId: fx.owner.id });
    expect(await row()).toMatchObject({ brain: "claude_code", audienceMode: "people", audienceUserIds: [] });
  });
});

describe("Usar planos de outras pessoas (ADR 0059 §3, amended 2026-11-04)", () => {
  test("an admin gives Dev Bia's plan: billed to Bia, and she takes it back in one click", async () => {
    const { fx, deps, machineId, bia, caio, account, row, audits } = await world();
    await account(ANAS, fx.owner.id);
    await account(BIAS, bia.id);
    // Admins hold it by default (and owners always): every plan on Dev's computer, each with its owner.
    const seen = await getAgentBrain(deps, caio.id, fx.org.id, fx.agent.id);
    expect(seen.canUseOthersPlans).toBe(true);
    expect(seen.accounts.map((a) => [a.id, a.ownerId, a.email])).toEqual([
      [ANAS, fx.owner.id, null],
      [BIAS, bia.id, null],
    ]);

    const lent = await setAgentBrain(deps, caio.id, fx.org.id, fx.agent.id, { brain: "claude_code", account: BIAS });
    expect(lent).toMatchObject({ brain: "claude_code", account: BIAS, onlyOwner: true });
    expect(await row()).toMatchObject({ brainAccountId: BIAS, brainAccountLentBy: caio.id });
    expect((await audits("account.lent"))[0]).toMatchObject({
      targetId: BIAS,
      details: { agentId: fx.agent.id, owner: bia.id },
    });
    // The plan stays Bia's: her usage, her limits. Its turns think with her account, and only she pays extra usage.
    const agent = await row();
    expect(await planIsOwners(fx.db, agent, machineId, { id: BIAS })).toBe(true);
    // Kept to Bia ("Só eu"), it thinks for nobody else's agent.
    await fx.db
      .update(schema.machineAccounts)
      .set({ serves: "owner", useMode: "owner" })
      .where(eq(schema.machineAccounts.id, BIAS));
    expect(await planIsOwners(fx.db, agent, machineId, { id: BIAS })).toBe(false);
    await fx.db
      .update(schema.machineAccounts)
      .set({ serves: "everyone", useMode: "everyone" })
      .where(eq(schema.machineAccounts.id, BIAS));
    expect((await brainAccountFor(fx.db, agent, "claude_code", machineId))?.id).toBe(BIAS);
    // Run errors and stand-in lines name it for anyone in the conversation: never its automatic name or its email.
    await fx.db
      .update(schema.machineAccounts)
      .set({ label: "Claude 3", email: "bia@example.com", plan: "max" })
      .where(eq(schema.machineAccounts.id, BIAS));
    expect((await brainAccountFor(fx.db, agent, "claude_code", machineId))?.label).toBe("Claude · Max");
    const usage = await recordPlanUsage(fx.db, {
      orgId: fx.org.id,
      agentId: fx.agent.id,
      provider: "claude_code",
      machineId,
      accountId: BIAS,
      inputTokens: 10,
      outputTokens: 5,
    });
    const [record] = await fx.db
      .select()
      .from(schema.usageRecords)
      .where(eq(schema.usageRecords.id, usage ?? ""));
    expect(record).toMatchObject({ brainAccountId: BIAS, billedTo: "plan", costNanoUsd: 0 });
    // Its long work never spends Bia's paid extra usage.
    expect(paysExtraUsage(await row())).toBe(false);

    // Only Bia takes it back; Dev goes back to the computer's own sign-in, which is its owner's.
    expect((await takeBackPlan(deps, caio.id, fx.org.id, BIAS).catch((e) => e)).code).toBe("account.not_owner");
    expect(await takeBackPlan(deps, bia.id, fx.org.id, BIAS, fx.agent.id)).toEqual({ agentIds: [fx.agent.id] });
    expect(await row()).toMatchObject({ brainAccountId: null, brainAccountLentBy: null, brain: "claude_code" });
    expect((await audits("account.taken_back"))[0]).toMatchObject({
      actorId: bia.id,
      details: { agentId: fx.agent.id, lentBy: caio.id },
    });
  });

  test("a plan given leaves with its own switch; only the owner's own plan pays extra usage", async () => {
    const { fx, deps, bia, caio, account, row } = await world();
    await account(BIAS, bia.id);
    // Dev's long work may use its owner's own plan's paid extra usage, never Bia's given to it.
    expect(paysExtraUsage(await row())).toBe(true);
    const lent = await setAgentBrain(deps, caio.id, fx.org.id, fx.agent.id, { brain: "claude_code", account: BIAS });
    expect(paysExtraUsage(await row())).toBe(false);
    // Older phone builds read the view's switch.
    expect(lent.extraUsage).toBe(false);
    // On her plan someone let everyone talk to Dev.
    await fx.db.update(schema.agents).set({ audienceMode: "everyone" }).where(eq(schema.agents.id, fx.agent.id));
    await takeBackPlan(deps, bia.id, fx.org.id, BIAS, fx.agent.id);
    // Back on its owner's own sign-in, which answers no one else until its owner says so.
    expect(await row()).toMatchObject({ brain: "claude_code", audienceMode: "owner" });
    expect(paysExtraUsage(await row())).toBe(true);
  });

  test("a login another agent has stays there; taking back from all leaves Bia's own agents alone", async () => {
    const { fx, deps, machineId, bia, caio, account, row } = await world();
    await account(BIAS, bia.id);
    const agentOf = async (name: string, ownerUserId: string) => {
      const [a] = await fx.db
        .insert(schema.agents)
        .values({
          orgId: fx.org.id,
          name,
          handle: name.toLowerCase(),
          model: "claude-sonnet-5-5",
          ownerUserId,
          machineId,
        })
        .returning();
      if (!a) throw new Error("no agent");
      return a;
    };
    const bea = await agentOf("Bea", bia.id);
    const theo = await agentOf("Theo", fx.owner.id);
    await setAgentBrain(deps, bia.id, fx.org.id, bea.id, { brain: "claude_code", account: BIAS });
    // Bia's own agent has her login: nobody else takes it, moving or not.
    for (const move of [false, true]) {
      const taken = await setAgentBrain(deps, caio.id, fx.org.id, fx.agent.id, {
        brain: "claude_code",
        account: BIAS,
        moveAccount: move,
      }).catch((e) => e);
      expect(taken.code).toBe("account.in_use");
    }
    // Made for all of her agents there, it thinks for the ones others give it too.
    await fx.db.update(schema.machineAccounts).set({ shared: true }).where(eq(schema.machineAccounts.id, BIAS));
    await setAgentBrain(deps, caio.id, fx.org.id, fx.agent.id, { brain: "claude_code", account: BIAS });
    await setAgentBrain(deps, fx.owner.id, fx.org.id, theo.id, { brain: "claude_code", account: BIAS });
    expect((await row(theo.id)).brainAccountLentBy).toBe(fx.owner.id);
    const back = await takeBackPlan(deps, bia.id, fx.org.id, BIAS);
    expect(back.agentIds.sort()).toEqual([fx.agent.id, theo.id].sort());
    expect(await row(bea.id)).toMatchObject({ brainAccountId: BIAS, brainAccountLentBy: null });
  });

  test("Lodi on a teammate's plan: given by whoever manages it while the plan serves everyone, never one kept to its owner", async () => {
    const { fx, deps, bia, caio, account, editor } = await world();
    await account(BIAS, bia.id);
    const [lodi] = await fx.db
      .insert(schema.agents)
      .values({ orgId: fx.org.id, name: "Lodi", handle: "lodi", model: "claude-sonnet-5-5", builtin: "right_hand" })
      .returning();
    if (!lodi) throw new Error("no agent");
    const dan = await editor();
    await fx.db
      .update(schema.machineAccounts)
      .set({ serves: "owner", useMode: "owner" })
      .where(eq(schema.machineAccounts.id, BIAS));
    const refused = await setAgentBrain(deps, caio.id, fx.org.id, lodi.id, {
      brain: "claude_code",
      account: BIAS,
    }).catch((e) => e);
    expect(refused.code).toBe("account.not_owner");
    await fx.db
      .update(schema.machineAccounts)
      .set({ serves: "everyone", useMode: "everyone" })
      .where(eq(schema.machineAccounts.id, BIAS));
    expect(
      await setAgentBrain(deps, dan.id, fx.org.id, lodi.id, { brain: "claude_code", account: BIAS }),
    ).toMatchObject({ account: BIAS });
    await setAgentBrain(deps, dan.id, fx.org.id, lodi.id, { brain: "model" });
    const view = await setAgentBrain(deps, caio.id, fx.org.id, lodi.id, { brain: "claude_code", account: BIAS });
    expect(view).toMatchObject({ account: BIAS, onlyOwner: true });
    const [saved] = await fx.db.select().from(schema.agents).where(eq(schema.agents.id, lodi.id));
    expect(saved).toMatchObject({ brainAccountId: BIAS, brainAccountLentBy: caio.id, planForOthers: false });
    expect(await takeBackPlan(deps, bia.id, fx.org.id, BIAS)).toEqual({ agentIds: [lodi.id] });
  });
});

test("a model its plan's list dropped since: a save that repeats it goes through, a new choice of it doesn't", async () => {
  const { fx, deps } = await world();
  const save = (input: Parameters<typeof setAgentBrain>[4]) =>
    setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, input);
  await save({ brain: "claude_code", model: "hy3" });
  const table = CODING_PLANS.opencode.claudeCode.models;
  learnPlanModels({ opencode: table.filter((m) => m.id !== "hy3") });
  try {
    expect(await save({ brain: "claude_code", model: "hy3" })).toMatchObject({ model: "hy3" });
    await save({ model: "opus" });
    await expect(save({ model: "hy3" })).rejects.toBeInstanceOf(ValidationError);
  } finally {
    learnPlanModels({ opencode: table });
  }
});

describe("what the agent thinks with changes: its computer waits look again", () => {
  /** A run of Dev parked with `transcript`; `wokenNow` says whether a brain change queued it again. */
  const parked = async (
    fx: Fixture,
    transcript: Record<string, unknown>,
    status: "waiting_input" | "waiting_approval" = "waiting_input",
  ) => {
    const [run] = await fx.db
      .insert(schema.agentRuns)
      .values({
        orgId: fx.org.id,
        agentId: fx.agent.id,
        channelId: fx.general.id,
        threadRootId: crypto.randomUUID(),
        triggerMessageId: crypto.randomUUID(),
        trigger: "mention",
        hop: 1,
        status,
        transcript,
      })
      .returning();
    if (!run) throw new Error("no run");
    return run.id;
  };
  const offline = (machineId: string, extra: Record<string, unknown> = {}) => ({
    waitingForBrain: { kind: "claude_code", machineId, code: "machine_offline", waitId: Bun.randomUUIDv7() },
    ...extra,
  });
  const wokenNow = async (fx: Fixture, runId: string) =>
    (await fx.db.select({ key: schema.outbox.dedupeKey }).from(schema.outbox)).some((j) =>
      j.key?.startsWith(`agent_run.execute:${runId}:switched:`),
    );

  test("a plan taken back, the computer moved or removed: its computer waits go on, a person's answer still waits", async () => {
    const { fx, deps, machineId, bia, caio, account } = await world();
    await account(BIAS, bia.id);
    await setAgentBrain(deps, caio.id, fx.org.id, fx.agent.id, { brain: "claude_code", account: BIAS });
    const onPlan = await parked(fx, offline(machineId));
    const question = await parked(fx, { messages: [] });
    const approval = await parked(fx, { messages: [] }, "waiting_approval");
    await takeBackPlan(deps, bia.id, fx.org.id, BIAS, fx.agent.id);
    expect(await wokenNow(fx, onPlan)).toBe(true);
    expect(await wokenNow(fx, question)).toBe(false);
    expect(await wokenNow(fx, approval)).toBe(false);

    const moved = await parked(fx, offline(machineId));
    await setAgentComputerTarget({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.agent.id, null);
    expect(await wokenNow(fx, moved)).toBe(true);

    await fx.db.update(schema.agents).set({ machineId }).where(eq(schema.agents.id, fx.agent.id));
    const removed = await parked(fx, offline(machineId));
    const [machine] = await fx.db.select().from(schema.machines).where(eq(schema.machines.id, machineId));
    if (!machine) throw new Error("no machine");
    await removeMachine({ db: fx.db, pubsub: fx.pubsub }, machine, { type: "person", id: fx.owner.id });
    expect(await wokenNow(fx, removed)).toBe(true);
  });

  test("moved to another computer, then its account there saved: one wake, due only after the save could land", async () => {
    const { fx, deps, machineId } = await world();
    const other = await pairMachine({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, {
      name: "mini",
      protocol: ACCOUNTS_PROTOCOL,
      exec: true,
    });
    await fx.db
      .update(schema.machines)
      .set({ executors: { claude: { version: "2.1.304", loggedIn: true }, detectedAt: new Date().toISOString() } })
      .where(eq(schema.machines.id, other.machineId));
    await fx.db.insert(schema.machineAccounts).values({
      id: MINIS,
      orgId: fx.org.id,
      machineId: other.machineId,
      kind: "claude_code",
      label: "mini",
      status: "active",
      createdBy: fx.owner.id,
    });
    await fx.db.update(schema.agents).set({ brain: "claude_code" }).where(eq(schema.agents.id, fx.agent.id));
    const waiting = await parked(fx, offline(machineId));
    const jobs = async () =>
      (await fx.db.select().from(schema.outbox)).filter((j) =>
        j.dedupeKey?.startsWith(`agent_run.execute:${waiting}:`),
      );
    const before = Date.now();
    await setAgentComputerTarget(
      { db: fx.db, pubsub: fx.pubsub },
      fx.owner.id,
      fx.org.id,
      fx.agent.id,
      other.machineId,
    );
    const [moved] = await jobs();
    expect(moved?.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(before + TARGET_WAKE_DELAY_MS);
    await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { brain: "claude_code", account: MINIS });
    const after = await jobs();
    expect(after).toHaveLength(1);
    expect(after[0]?.nextAttemptAt.getTime()).toBe(moved?.nextAttemptAt.getTime());
  });

  test("a new owner who doesn't own the plan: its computer waits go on through the API", async () => {
    const { fx, machineId, bia, account } = await world();
    await account(ANAS, fx.owner.id);
    await fx.db
      .update(schema.agents)
      .set({ brain: "claude_code", brainAccountId: ANAS })
      .where(eq(schema.agents.id, fx.agent.id));
    const waiting = await parked(fx, offline(machineId));
    await updateAgent(fx.db, fx.owner.id, fx.org.id, fx.agent.id, { ownerUserId: bia.id });
    expect(await wokenNow(fx, waiting)).toBe(true);
  });

  test("its owner deletes their account: back on the API, its computer waits go on", async () => {
    const { fx, machineId, bia } = await world();
    await fx.db
      .update(schema.agents)
      .set({ brain: "claude_code", ownerUserId: bia.id })
      .where(eq(schema.agents.id, fx.agent.id));
    const waiting = await parked(fx, offline(machineId));
    expect(await deleteAccount(fx.db, bia.id)).toBe(true);
    expect(await wokenNow(fx, waiting)).toBe(true);
  });

  test("a turn its computer cut off after tools ran keeps waiting for that computer on a brain change", async () => {
    const { fx, deps, machineId } = await world();
    await fx.db.update(schema.agents).set({ brain: "claude_code" }).where(eq(schema.agents.id, fx.agent.id));
    const dropped = (executed: string[]) => ({
      waitingForBrain: { kind: "claude_code", machineId, code: "machine_dropped", waitId: Bun.randomUUIDv7() },
      interruptedTurn: { prompt: "Open the PR and post in #ops", executed, drops: 1 },
    });
    const ranTools = await parked(fx, dropped(["github_open_pr", "post_message"]));
    const noTools = await parked(fx, dropped([]));
    // The plan cut it mid-work with tools its CLI ran but can't name, then its computer went away.
    const planCut = await parked(
      fx,
      offline(machineId, { interruptedTurn: { prompt: "Open the PR", executed: [], cause: "plan_limit" } }),
    );
    await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { brain: "model" });
    expect(await wokenNow(fx, ranTools)).toBe(false);
    expect(await wokenNow(fx, planCut)).toBe(false);
    expect(await wokenNow(fx, noTools)).toBe(true);
  });
});

describe("the key an agent on the API thinks with (the picker's Conta)", () => {
  test("its own key; else its provider's, though nobody made it the default; none without one or on a plan", async () => {
    const { fx, deps } = await world();
    const keyId = async () => (await getAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id)).keyId;
    const agent = (patch: Partial<typeof schema.agents.$inferInsert>) =>
      fx.db.update(schema.agents).set(patch).where(eq(schema.agents.id, fx.agent.id));
    // The fixture's agent points at the workspace's only key, added without being made the default.
    expect(await keyId()).toBe(fx.credential.id);
    // With no key of its own its calls take its provider's all the same: the picker shows that one chosen.
    await agent({ credentialId: null });
    expect(await keyId()).toBe(fx.credential.id);
    // On a plan it thinks with no key.
    await agent({ brain: "claude_code" });
    expect(await keyId()).toBeNull();
    // With no live key, none (the server's own may serve).
    await agent({ brain: "model" });
    await fx.db
      .update(schema.providerCredentials)
      .set({ revokedAt: new Date() })
      .where(eq(schema.providerCredentials.id, fx.credential.id));
    expect(await keyId()).toBeNull();
  });

  test("returns the stored API model on the API brain (and null on a plan) while keeping model/effectiveModel null", async () => {
    const { fx, deps } = await world();
    const agent = (patch: Partial<typeof schema.agents.$inferInsert>) =>
      fx.db.update(schema.agents).set(patch).where(eq(schema.agents.id, fx.agent.id));
    const customModel = `custom:${fx.credential.id}:deepseek-v4.1-flash`;
    await agent({ brain: "model", model: customModel, brainEffort: "medium" });
    const onApi = await getAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id);
    expect(onApi.model).toBeNull();
    expect(onApi.effectiveModel).toBeNull();
    expect(onApi.apiModel).toBe(customModel);
    expect(onApi.effort).toBe("medium");
    // PUT .../brain keeps apiModel on the returned view too.
    const afterEffort = await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, {
      brain: "model",
      effort: "high",
    });
    expect(afterEffort.apiModel).toBe(customModel);
    expect(afterEffort.effort).toBe("high");
    // On a plan, apiModel is null.
    await agent({ brain: "claude_code" });
    const onPlan = await getAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id);
    expect(onPlan.apiModel).toBeNull();
  });
});

describe("an agent with no computer given a plan's account", () => {
  test("moves to the account's computer, with the workspace's other agents that have none when it is the workspace's", async () => {
    const { fx, deps, machineId, account, row, audits } = await world();
    await fx.db.update(schema.machines).set({ kind: "host" }).where(eq(schema.machines.id, machineId));
    await account(ANAS, fx.owner.id);
    await fx.db.update(schema.agents).set({ machineId: null }).where(eq(schema.agents.id, fx.agent.id));
    const [theo] = await fx.db
      .insert(schema.agents)
      .values({ orgId: fx.org.id, name: "Theo", handle: "theo", model: "claude-sonnet-5-5", ownerUserId: fx.owner.id })
      .returning();
    if (!theo) throw new Error("no agent");
    const saved = await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, {
      brain: "claude_code",
      account: ANAS,
    });
    expect(saved).toMatchObject({ brain: "claude_code", account: ANAS, computer: { machineId } });
    expect(await row()).toMatchObject({ machineId, brain: "claude_code", brainAccountId: ANAS });
    // Theo is on that computer now with no AI yet: the same account is one pick away there.
    expect(await row(theo.id)).toMatchObject({ machineId, brain: "model", brainAccountId: null });
    expect((await audits("agent.computer_target")).map((a) => a.targetId).sort()).toEqual(
      [fx.agent.id, theo.id].sort(),
    );
  });

  test("on a person's own connected computer, only the agent being saved moves there", async () => {
    const { fx, deps, machineId, account, row, audits } = await world();
    await account(ANAS, fx.owner.id);
    await fx.db.update(schema.agents).set({ machineId: null }).where(eq(schema.agents.id, fx.agent.id));
    const [theo] = await fx.db
      .insert(schema.agents)
      .values({ orgId: fx.org.id, name: "Theo", handle: "theo", model: "claude-sonnet-5-5", ownerUserId: fx.owner.id })
      .returning();
    if (!theo) throw new Error("no agent");
    await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { brain: "claude_code", account: ANAS });
    expect(await row()).toMatchObject({ machineId, brain: "claude_code", brainAccountId: ANAS });
    expect(await row(theo.id)).toMatchObject({ machineId: null });
    expect((await audits("agent.computer_target")).map((a) => a.targetId)).toEqual([fx.agent.id]);
  });

  test("a save refused by its checks moves nothing", async () => {
    const { fx, deps, machineId, account, row } = await world();
    await fx.db.update(schema.machines).set({ kind: "host" }).where(eq(schema.machines.id, machineId));
    await account(ANAS, fx.owner.id);
    await fx.db.update(schema.agents).set({ machineId: null }).where(eq(schema.agents.id, fx.agent.id));
    const refused = await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, {
      brain: "claude_code",
      account: ANAS,
      effort: "huge",
    }).catch((e) => e);
    expect(refused).toBeInstanceOf(ValidationError);
    expect(await row()).toMatchObject({ machineId: null });
  });

  test("an account of another brain, or on a computer the person may not give it, moves nothing", async () => {
    const { fx, deps, bia, account, row } = await world();
    await account(ANAS, fx.owner.id);
    await fx.db.update(schema.agents).set({ machineId: null }).where(eq(schema.agents.id, fx.agent.id));
    const wrong = await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, {
      brain: "codex",
      account: ANAS,
    }).catch((e) => e);
    expect(wrong).toBeInstanceOf(ConflictError);
    expect(await row()).toMatchObject({ machineId: null });
    // Ana connected the mac: Bia's own agent can't be given it by her.
    await fx.db.update(schema.agents).set({ ownerUserId: bia.id }).where(eq(schema.agents.id, fx.agent.id));
    const theirs = await setAgentBrain(deps, bia.id, fx.org.id, fx.agent.id, {
      brain: "claude_code",
      account: ANAS,
    }).catch((e) => e);
    expect(theirs).toBeInstanceOf(ForbiddenError);
    expect(await row()).toMatchObject({ machineId: null });
  });
});
