import { afterEach, describe, expect, test } from "bun:test";
import { and, asc, eq, schema, sql } from "@agenteschat/db";
import {
  AUTO_MODEL,
  customModelId,
  MODEL_CATALOG,
  MODEL_TIERS,
  modelForTier,
  parseOpenRouterModels,
  setOpenRouterModels,
  systemText,
} from "@agenteschat/providers";
import { CODING_PLANS, planModel } from "@agenteschat/providers/plans";
import fixture from "../../providers/test/fixtures/openrouter-models.json";
import {
  agentBrainLines,
  answerQuestion,
  autoApplied,
  autoModelFor,
  autoWanted,
  type BrainPlan,
  brainModelForTier,
  cheapModelForOrg,
  checkEndpoint,
  chooseAutoModel,
  createAgent,
  createCredential,
  createFakeJudge,
  drainOutbox,
  fallbackChoice,
  getAgent,
  isBrainEffortSetting,
  type Judge,
  keptAutoChoice,
  NEW_AGENT_DEFAULTS,
  needsAutoChoice,
  normalizeBrainModel,
  operatorRunTrace,
  postPersonMessage,
  QUICK_TURN_NOTE,
  updateAgent,
  updateOrgSettings,
  ValidationError,
  withAuto,
} from "../src";
import { type Fixture, SECRET, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  setOpenRouterModels({}, 0);
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const input = {
  orgId: "o",
  agent: { name: "Ada", role: "Developer", instructions: "Answer briefly." },
  message: "refatora o módulo de cobrança e roda os testes",
  recent: ["person: a cobrança está falhando"],
  routine: false,
  mission: true,
  computer: true,
  tools: true,
};

describe("chooseAutoModel", () => {
  test("one judge request with two choices: the tier and the effort, with a one-line reason", async () => {
    const judge = createFakeJudge((kind, id) =>
      kind === "auto_model" ? (id === "tier" ? "large" : "high") : undefined,
    );
    const choice = await chooseAutoModel(judge, { ...input, agentId: "a", runId: "r" });
    expect(choice).toMatchObject({ tier: "large", effort: "high", source: "judge" });
    expect(choice.reason).toBe("Hard or long work (100%); high effort (100%).");
    expect(judge.calls).toHaveLength(1);
    const call = judge.calls[0];
    expect(call).toMatchObject({ kind: "auto_model", orgId: "o", agentId: "a", runId: "r" });
    expect(Object.keys(call?.questions ?? {})).toEqual(["tier", "effort"]);
    const { tier, effort } = call?.questions ?? {};
    expect(Object.keys((tier as { criteria: Record<string, string> }).criteria)).toEqual(["small", "medium", "large"]);
    expect(Object.keys((effort as { criteria: Record<string, string> }).criteria)).toEqual(["low", "medium", "high"]);
    expect(call?.state).toMatchObject({
      message: input.message,
      recent: "person: a cobrança está falhando",
      run: { started_by_a_routine: false, part_of_a_mission: true, works_on_a_computer: true, has_tools: true },
    });
    // Any judge answers (Jev, or the org's cheap model): only the choice is used, never a probability.
    expect(call?.calibrated).toBeUndefined();
  });

  test("acting for the person with tools is never the small tier: it only answers", async () => {
    const judge = createFakeJudge(() => "medium");
    await chooseAutoModel(judge, { ...input, message: "abre example.com e tira uma captura da tela" });
    const tier = judge.calls[0]?.questions.tier as { criteria: Record<string, string> } | undefined;
    const acting =
      "acting for the person with tools (opening a site, taking a screenshot, clicking or filling in a page, running a command, changing files, sending something)";
    expect(tier?.criteria.small).toStartWith("A quick, simple turn that only answers: a greeting or thanks,");
    expect(tier?.criteria.small).toEndWith(`Never ${acting}.`);
    expect(tier?.criteria.medium).toContain(acting);
  });

  test("doubting an earlier answer is never the small tier: it means checking the work again", async () => {
    const judge = createFakeJudge(() => "medium");
    await chooseAutoModel(judge, { ...input, message: "tem certeza?" });
    const tier = judge.calls[0]?.questions.tier as { criteria: Record<string, string> } | undefined;
    expect(tier?.criteria.small).toContain("Never doubting or questioning an earlier answer or result");
    expect(QUICK_TURN_NOTE).toContain("when it questions an earlier answer, check before you reply");
  });

  test("the judge waits until the run's context is built when that takes longer than its floor", async () => {
    const answer = { tier: { choice: "large" }, effort: { choice: "high", probabilities: { high: 0.7 } } };
    const late: Judge = { name: "late", ask: () => Bun.sleep(40).then(() => answer) };
    expect(await chooseAutoModel(late, { ...input, timeoutMs: 5, until: Bun.sleep(80) })).toMatchObject({
      tier: "large",
      source: "judge",
      effortP: 0.7,
    });
    expect(await chooseAutoModel(late, { ...input, timeoutMs: 5, until: Promise.resolve() })).toMatchObject({
      source: "timeout",
    });
  });

  test("a go-ahead, a next step or setup work is never the small tier, however short the message", async () => {
    const judge = createFakeJudge(() => "medium");
    await chooseAutoModel(judge, { ...input, message: "pode seguir" });
    const tier = judge.calls[0]?.questions.tier as { criteria: Record<string, string> } | undefined;
    for (const words of ["a go-ahead or 'continue'", "the next step of work already under way", "configuring"]) {
      expect(tier?.criteria.small).toContain(words);
      expect(tier?.criteria.medium).toContain(words);
    }
  });

  test("content for publication and redoing rejected work are the large tier, never the medium one", async () => {
    const judge = createFakeJudge((_kind, id) => (id === "tier" ? "large" : "high"));
    await chooseAutoModel(judge, { ...input, mission: false, message: "não gostei, refaz o roteiro do vídeo" });
    const questions = judge.calls[0]?.questions as Record<
      string,
      { instructions: string; criteria: Record<string, string> }
    >;
    const tier = questions.tier?.criteria;
    for (const words of [
      "writing or revising content for publication or for a client",
      "redoing work the person rejected",
    ]) {
      expect(tier?.large).toContain(words);
      expect(tier?.medium).toContain(`Never ${words}`);
      expect(tier?.small).not.toContain(words);
    }
    expect(questions.tier?.instructions).toContain("redoing rejected work usually need more");
    expect(questions.effort?.criteria.high).toContain("the person rejected an earlier result");
  });

  test("the small tier only when the judge is sure, and never in a mission: else medium", async () => {
    const unsure = (p: number): Judge => ({
      name: "unsure",
      ask: async () => ({
        tier: { choice: "small", probabilities: { small: p, medium: 1 - p } },
        effort: { choice: "low", probabilities: { low: 1 } },
      }),
    });
    const quick = { ...input, mission: false, message: "valeu" };
    expect(await chooseAutoModel(unsure(0.9), quick)).toMatchObject({ tier: "small", tierP: 0.9 });
    const floored = await chooseAutoModel(unsure(0.6), quick);
    expect(floored).toMatchObject({ tier: "medium", effort: "low", source: "judge" });
    expect(floored.reason).toBe("Everyday work (small not sure enough (60%)); low effort.");
    expect(floored.tierP).toBeUndefined();
    expect(await chooseAutoModel(unsure(0.95), { ...quick, mission: true })).toMatchObject({
      tier: "medium",
      reason: "Everyday work (part of a mission); low effort.",
    });
    // A floored small in a conversation that ran bigger keeps that bigger tier for the hour.
    const now = Date.now();
    expect(
      keptAutoChoice(
        floored,
        { updatedAt: new Date(now - 60_000), autoModel: { tier: "large", effort: "high", source: "judge" } },
        now,
      ),
    ).toMatchObject({ tier: "large", source: "conversation" });
  });

  test("high effort below the large tier only when the judge is sure, where a person waits: else medium", async () => {
    const judged = (tier: "small" | "medium" | "large", p?: number): Judge => ({
      name: "judged",
      ask: async () => ({
        tier: { choice: tier, probabilities: { [tier]: 0.9 } },
        effort: { choice: "high", ...(p === undefined ? {} : { probabilities: { high: p, medium: 1 - p } }) },
      }),
    });
    const asked = { ...input, mission: false, message: "corrige o teste que está falhando" };
    const unsure = await chooseAutoModel(judged("medium", 0.55), asked);
    expect(unsure).toMatchObject({ tier: "medium", effort: "medium", source: "judge" });
    expect(unsure.reason).toBe("Everyday work (90%); medium effort (high not sure enough (55%)).");
    expect(await chooseAutoModel(judged("medium", 0.6), asked)).toMatchObject({ effort: "high" });
    // A judge that gives no probabilities is taken at its word.
    expect(await chooseAutoModel(judged("medium"), asked)).toMatchObject({ effort: "high" });
    // Hard work, a routine nobody waits on and a mission's plan keep the judge's pick.
    expect(await chooseAutoModel(judged("large", 0.4), asked)).toMatchObject({ tier: "large", effort: "high" });
    expect(await chooseAutoModel(judged("medium", 0.4), { ...asked, routine: true })).toMatchObject({ effort: "high" });
    expect(await chooseAutoModel(judged("medium", 0.4), { ...asked, mission: true })).toMatchObject({ effort: "high" });
  });

  test("never blocks the run: a timeout, a failure or an answer off the list is medium/medium, and says why", async () => {
    const slow: Judge = { name: "slow", ask: () => new Promise(() => {}) };
    expect(await chooseAutoModel(slow, { ...input, timeoutMs: 5 })).toEqual({
      tier: "medium",
      effort: "medium",
      reason: "The judge didn't answer in time: medium tier, medium effort.",
      source: "timeout",
    });
    // Past 0.8 s the run doesn't wait for it.
    const late: Judge = { name: "late", ask: () => Bun.sleep(900).then(() => ({})) };
    expect(await chooseAutoModel(late, input)).toMatchObject({ source: "timeout" });
    const broken: Judge = {
      name: "broken",
      ask: async () => {
        throw new Error("down");
      },
    };
    expect(await chooseAutoModel(broken, input)).toMatchObject({ tier: "medium", effort: "medium", source: "error" });
    const odd = createFakeJudge((_kind, id) => (id === "tier" ? "huge" : "low"));
    expect(await chooseAutoModel(odd, input)).toMatchObject({ tier: "medium", effort: "medium", source: "error" });
  });
});

test("keptAutoChoice: a conversation keeps a judged tier and effort for the hour from when it was chosen", () => {
  const now = Date.parse("2026-11-21T12:00:00Z");
  const prev = (tier: string, effort: string, minutesAgo = 10, more: Record<string, unknown> = {}) => ({
    updatedAt: new Date(now - minutesAgo * 60_000),
    autoModel: { tier, effort, source: "judge", ...more },
  });
  const judged = (
    tier: "small" | "medium" | "large",
    effort: "low" | "medium" | "high",
    tierP?: number,
    effortP?: number,
  ) => ({
    tier,
    effort,
    reason: "r",
    source: "judge" as const,
    ...(tierP === undefined ? {} : { tierP }),
    ...(effortP === undefined ? {} : { effortP }),
  });
  const stamped = (c: ReturnType<typeof judged>) => ({ ...c, chosenAt: now });
  // A downgrade to medium, or less effort on the same tier, waits for the hour.
  expect(keptAutoChoice(judged("medium", "low"), prev("large", "high"), now)).toMatchObject({
    tier: "large",
    effort: "high",
    source: "conversation",
    chosenAt: now - 10 * 60_000,
  });
  expect(keptAutoChoice(judged("medium", "low"), prev("medium", "high"), now).source).toBe("conversation");
  // A judged small tier goes through: cheaper than the big tier even with its cache.
  expect(keptAutoChoice(judged("small", "low"), prev("large", "high"), now)).toEqual(stamped(judged("small", "low")));
  // More effort on the same tier: taken when the judge is sure, kept otherwise.
  expect(keptAutoChoice(judged("medium", "high", 0.9, 0.7), prev("medium", "low"), now)).toEqual(
    stamped(judged("medium", "high", 0.9, 0.7)),
  );
  expect(keptAutoChoice(judged("medium", "high", 0.9, 0.5), prev("medium", "low"), now)).toMatchObject({
    effort: "low",
    source: "conversation",
  });
  // A small tier is never kept, whatever comes next.
  expect(keptAutoChoice(fallbackChoice("timeout"), prev("small", "low"), now)).toEqual(fallbackChoice("timeout"));
  expect(keptAutoChoice(judged("medium", "low", 0.3), prev("small", "low"), now).tier).toBe("medium");
  // A judge that didn't answer doesn't move a medium or large one.
  expect(keptAutoChoice(fallbackChoice("timeout"), prev("large", "high"), now)).toMatchObject({
    tier: "large",
    source: "conversation",
  });
  // A bigger tier the judge is sure of is an upgrade; one it isn't sure of is not.
  expect(keptAutoChoice(judged("large", "high", 0.9), prev("medium", "medium"), now)).toEqual(
    stamped(judged("large", "high", 0.9)),
  );
  expect(keptAutoChoice(judged("large", "high", 0.4), prev("medium", "medium"), now).tier).toBe("medium");
  // The hour runs from when the judge chose, not from the last run that kept it: no sliding.
  const keptOnce = prev("large", "high", 1, { source: "conversation", chosenAt: now - 61 * 60_000 });
  expect(keptAutoChoice(judged("medium", "low"), keptOnce, now)).toEqual(stamped(judged("medium", "low")));
  const keptRecently = prev("large", "high", 1, { source: "conversation", chosenAt: now - 30 * 60_000 });
  expect(keptAutoChoice(judged("medium", "low"), keptRecently, now)).toMatchObject({
    source: "conversation",
    chosenAt: now - 30 * 60_000,
  });
  // A fallback is no choice the judge made: nothing to keep.
  expect(keptAutoChoice(judged("medium", "low"), prev("large", "high", 1, { source: "timeout" }), now)).toEqual(
    stamped(judged("medium", "low")),
  );
  // Past the hour, nothing before it, or the same choice: the new one as it is.
  expect(keptAutoChoice(judged("small", "low"), prev("large", "high", 61), now)).toEqual(
    stamped(judged("small", "low")),
  );
  expect(keptAutoChoice(judged("small", "low"), null, now)).toEqual(stamped(judged("small", "low")));
  expect(keptAutoChoice(judged("large", "high"), prev("large", "high"), now).source).toBe("judge");
  expect(keptAutoChoice(judged("small", "low"), { updatedAt: new Date(now), autoModel: null }, now).tier).toBe("small");
});

describe("one decision, mapped per brain", () => {
  const agent = { model: AUTO_MODEL, brain: "model", brainModel: null, brainEffort: null };
  const choice = { tier: "small" as const, effort: "low" as const };

  test("the API line of each provider, the nearest smaller model when a line has no such tier", () => {
    expect(modelForTier("anthropic", "small")).toBe("claude-haiku-5-5");
    expect(modelForTier("anthropic", "medium")).toBe("claude-sonnet-5-5");
    expect(modelForTier("anthropic", "large")).toBe("claude-opus-5-5");
    expect(modelForTier("openai", "small")).toBe("gpt-6-luna");
    expect(modelForTier("openai", "large")).toBe("gpt-6.2-sol");
    expect(modelForTier("nobody", "large")).toBeNull();
  });

  test("Claude Code's aliases and Codex's models", () => {
    expect(brainModelForTier("claude_code", "small")).toBe("haiku");
    expect(brainModelForTier("claude_code", "medium")).toBe("sonnet");
    expect(brainModelForTier("claude_code", "large")).toBe("opus");
    expect(brainModelForTier("codex", "small")).toBe("gpt-6-luna");
    expect(brainModelForTier("codex", "large")).toBe("gpt-6.2-sol");
    expect(brainModelForTier("model", "large")).toBeUndefined();
  });

  test("Claude Code: a tier's model no alias runs yet goes by its full id, never another tier's alias", () => {
    const opus = MODEL_CATALOG["claude-opus-5-5"];
    if (!opus) throw new Error("no Opus row");
    const { tier, ...untiered } = opus;
    MODEL_CATALOG["claude-opus-5-5"] = untiered;
    MODEL_CATALOG["claude-opus-9"] = { ...opus, label: "Claude Opus 9" };
    try {
      expect(tier).toBe("large");
      expect(brainModelForTier("claude_code", "large")).toBe("claude-opus-9");
      expect(brainModelForTier("claude_code", "medium")).toBe("sonnet");
      // On a coding plan that full id is no model of the plan's: it runs the plan's sonnet, as before.
      for (const plan of Object.values(CODING_PLANS))
        expect(planModel(plan, brainModelForTier("claude_code", "large"))).toEqual(planModel(plan, "sonnet"));
    } finally {
      MODEL_CATALOG["claude-opus-5-5"] = opus;
      delete MODEL_CATALOG["claude-opus-9"];
    }
  });

  test("on a coding plan the tier's alias runs the plan's model for it, whatever else the plan has", () => {
    const tiers = (plan: keyof typeof CODING_PLANS) =>
      MODEL_TIERS.map((tier) => planModel(CODING_PLANS[plan], brainModelForTier("claude_code", tier)).label);
    // Small, medium, large.
    expect(tiers("zai")).toEqual(["GLM-5.3 Flash", "GLM-5.3", "GLM-5.3"]);
    expect(tiers("kimi")).toEqual(["Kimi for Coding", "Kimi for Coding", "K3.1 Pro"]);
    expect(tiers("minimax")).toEqual(["MiniMax M3.1 Flash", "MiniMax M3.1 Flash", "MiniMax M4"]);
    expect(tiers("opencode")).toEqual(["Claude Haiku 5.5", "MiniMax M3", "MiniMax M3"]);
  });

  test("the API brain: the model of the tier from the agent's key's line, and the effort", () => {
    const plan: BrainPlan = { kind: "model" };
    expect(needsAutoChoice(agent, plan)).toBe(true);
    const applied = autoApplied(agent, plan, choice, "anthropic");
    expect(applied).toEqual({ apiModel: "claude-haiku-5-5", effort: "low" });
    expect(autoApplied(agent, plan, { tier: "large", effort: "high" }, "openai")).toEqual({
      apiModel: "gpt-6.2-sol",
      effort: "high",
    });
    const run = withAuto({ ...agent, id: "a" }, plan, applied);
    expect(run.agent).toEqual({ ...agent, id: "a", model: "claude-haiku-5-5" });
    expect(run.plan).toEqual({ kind: "model", effort: "low" });
    // A resumed run keeps the model it started with, whatever the keys say now.
    expect(autoApplied(agent, plan, { ...choice, apiModel: "claude-opus-5-5" }, "openai").apiModel).toBe(
      "claude-opus-5-5",
    );
  });

  test("a computer brain: its model and effort when they are auto; never another brain", () => {
    const cc = { model: "claude-sonnet-5-5", brain: "claude_code", brainModel: AUTO_MODEL, brainEffort: AUTO_MODEL };
    const plan: BrainPlan = {
      kind: "claude_code",
      model: AUTO_MODEL,
      session: { id: "s", resume: false, machineId: "m", cwd: "" },
    };
    expect(autoWanted(cc)).toBe(true);
    expect(needsAutoChoice(cc, plan)).toBe(true);
    const applied = autoApplied(cc, plan, { tier: "large", effort: "high" }, "anthropic");
    expect(applied).toEqual({ brainModel: "opus", effort: "high" });
    const run = withAuto(cc, plan, applied);
    expect(run.plan).toMatchObject({ kind: "claude_code", model: "opus", effort: "high", session: { id: "s" } });
    // The agent's own API model stays (its fallback answers with it).
    expect(run.agent.model).toBe("claude-sonnet-5-5");

    // Only the model on auto: the effort set by the person stays.
    const onlyModel = { ...cc, brainEffort: "max" };
    const codexPlan: BrainPlan = { kind: "codex", model: AUTO_MODEL, effort: "max" };
    const codex = { ...onlyModel, brain: "codex" };
    expect(withAuto(codex, codexPlan, autoApplied(codex, codexPlan, choice, "anthropic")).plan).toEqual({
      kind: "codex",
      model: "gpt-6-luna",
      effort: "max",
    });
    // A mission thinking with another brain than the agent's: the agent's effort doesn't apply there.
    expect(autoApplied(cc, { kind: "codex", model: "gpt-6-sol" }, choice, "anthropic")).toEqual({});
    expect(needsAutoChoice(cc, { kind: "codex", model: "gpt-6-sol" })).toBe(false);
  });

  test("a workspace endpoint: one of its own models for the tier, and no other line for it to fall back to", () => {
    const credentialId = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const endpoint = {
      credentialId,
      models: [
        { id: "broken", check: "failed" as const },
        { id: "good", check: "ok" as const },
      ],
    };
    const plan: BrainPlan = { kind: "model" };
    // The first model the admin checked `ok`: an endpoint declares no tiers, and a model that never called a tool is
    // no pick for an agent's work.
    expect(autoApplied(agent, plan, choice, "custom", undefined, endpoint)).toEqual({
      apiModel: customModelId(credentialId, "good"),
      effort: "low",
    });
    // Nothing checked yet: the endpoint's first, in the order the admin kept them.
    expect(autoModelFor("custom", "large", undefined, { ...endpoint, models: [{ id: "only" }] })).toBe(
      customModelId(credentialId, "only"),
    );
    // A workspace's own pick stands only on this endpoint's key; another endpoint's model would need another key.
    expect(autoModelFor("custom", "small", { small: customModelId(credentialId, "good") }, endpoint)).toBe(
      customModelId(credentialId, "good"),
    );
    expect(
      autoModelFor("custom", "small", { small: customModelId("11111111-1111-4111-8111-111111111111", "x") }, endpoint),
    ).toBe(customModelId(credentialId, "good"));
    // No endpoint read (a key with none): no model at all, never another provider's (the run fails as no AI).
    expect(autoModelFor("custom", "medium")).toBeNull();
    // Every other line keeps its own rule: OpenRouter's is its list, another provider's is the Anthropic line.
    expect(autoModelFor("openrouter", "medium")).toBeNull();
    expect(autoModelFor("nobody", "large")).toBe("claude-opus-5-5");
  });

  test("an OpenRouter key: its good picks per tier, or the workspace's own while OpenRouter lists them", () => {
    setOpenRouterModels(parseOpenRouterModels(fixture));
    const plan: BrainPlan = { kind: "model" };
    const pick = (tier: "small" | "medium" | "large", tiers?: Record<string, string>) =>
      autoApplied(agent, plan, { tier, effort: "low" }, "openrouter", tiers).apiModel;
    expect([pick("small"), pick("medium"), pick("large")]).toEqual([
      "~deepseek/deepseek-flash-latest",
      "~z-ai/glm-latest",
      "~anthropic/claude-sonnet-latest",
    ]);
    expect(pick("medium", { medium: "tencent/hy3-preview" })).toBe("tencent/hy3-preview");
    // One OpenRouter no longer lists, or another provider's: the default stands.
    expect(pick("medium", { medium: "acme/retired" })).toBe("~z-ai/glm-latest");
    expect(pick("medium", { medium: "claude-sonnet-5-5" })).toBe("~z-ai/glm-latest");
  });

  test("an API model on auto with a computer brain whose model and effort are pinned: nothing is asked", () => {
    const both = { model: AUTO_MODEL, brain: "codex", brainModel: "gpt-6-sol", brainEffort: "high" };
    const plan: BrainPlan = { kind: "codex", model: "gpt-6-sol", effort: "high" };
    expect(autoWanted(both)).toBe(false);
    expect(needsAutoChoice(both, plan)).toBe(false);
    expect(autoApplied(both, plan, choice, "anthropic")).toEqual({});
    expect(withAuto(both, plan, {}).plan).toEqual(plan);
    // Its effort left to the CLI's default is no auto either.
    expect(needsAutoChoice({ ...both, brainEffort: null }, { kind: "codex", model: "gpt-6-sol" })).toBe(false);
    // The right hand stands in on its key with the API model: that one is still chosen.
    const lodi = { ...both, builtin: "right_hand" };
    expect(autoWanted(lodi)).toBe(true);
    expect(needsAutoChoice(lodi, plan)).toBe(true);
    expect(autoApplied(lodi, plan, choice, "anthropic")).toEqual({ apiModel: "claude-haiku-5-5" });
  });

  test("nothing on auto: nothing to choose (a stale computer setting on the API brain asks nobody)", () => {
    const fixed = { model: "claude-sonnet-5-5", brain: "model", brainModel: AUTO_MODEL, brainEffort: AUTO_MODEL };
    expect(autoWanted(fixed)).toBe(false);
    expect(needsAutoChoice(fixed, { kind: "model" })).toBe(false);
  });

  test("the settings take auto: the agent's model, a computer brain's model and effort", () => {
    expect(normalizeBrainModel("claude_code", "auto")).toBe("auto");
    expect(normalizeBrainModel("codex", "Auto")).toBe("auto");
    expect(() => normalizeBrainModel("model", "auto")).toThrow(ValidationError);
    expect(isBrainEffortSetting("auto")).toBe(true);
    expect(isBrainEffortSetting("high")).toBe(true);
    expect(isBrainEffortSetting("turbo")).toBe(false);
  });
});

describe("the maker beside an agent on Automático", () => {
  test("its own key's, else the workspace's: the logo the app shows, never a generic mark", async () => {
    f = await setup();
    const line = async () => {
      const agent = await getAgent(f.db, f.org.id, f.agent.id);
      return agent ? (await agentBrainLines(f.db, f.owner.id, f.org.id, [agent])).get(agent.id) : undefined;
    };
    // A fixed model: its provider is the model's, read beside it.
    expect((await line())?.maker).toBeUndefined();
    const key = await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
      provider: "openai",
      label: "oa",
      apiKey: "sk-test-openai-key-1234567890",
    });
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: AUTO_MODEL, credentialId: key.id });
    expect(await line()).toMatchObject({ kind: "model", maker: "openai" });
    // No key of its own: the workspace's newest key, as its runs pick (`autoProvider`).
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { credentialId: null });
    await f.db
      .update(schema.providerCredentials)
      .set({ revokedAt: new Date() })
      .where(eq(schema.providerCredentials.id, key.id));
    expect((await line())?.maker).toBe("anthropic");
  });

  test("an endpoint key with no model to call names no maker, as its runs find no AI", async () => {
    f = await setup();
    const key = await createCredential(
      f.db,
      f.keyWrapper,
      f.owner.id,
      f.org.id,
      {
        provider: "custom",
        label: "GW",
        apiKey: "gw-key-1234567",
        endpoint: { style: "openai", baseURL: "https://gw.example/v1", models: [{ id: "llama-4" }] },
      },
      { net: { allowPrivate: true } },
    );
    // Written as the row keeps it: saving Automático on an endpoint key pins one of its models instead.
    await f.db
      .update(schema.agents)
      .set({ model: AUTO_MODEL, credentialId: key.id })
      .where(eq(schema.agents.id, f.agent.id));
    const line = async () => {
      const agent = await getAgent(f.db, f.org.id, f.agent.id);
      return agent ? (await agentBrainLines(f.db, f.owner.id, f.org.id, [agent])).get(agent.id) : undefined;
    };
    expect((await line())?.maker).toBe("custom");
    await f.db
      .update(schema.providerCredentials)
      .set({ options: { endpoint: { style: "openai", baseURL: "https://gw.example/v1", models: [] } } })
      .where(eq(schema.providerCredentials.id, key.id));
    expect(await line()).toMatchObject({ kind: "model" });
    expect((await line())?.maker).toBeUndefined();
  });
});

describe("new agents start on Automático", () => {
  test("no model chosen: auto for the API and for any computer brain; a fixed model leaves the brain's default", async () => {
    f = await setup();
    const born = await createAgent(f.db, f.owner.id, f.org.id, { name: "Eva", handle: "eva" }, NEW_AGENT_DEFAULTS);
    expect(born).toMatchObject({ model: "auto", brain: "model", brainModel: "auto", brainEffort: "auto" });
    const fixed = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Leo", handle: "leo", model: "claude-sonnet-5-5" },
      NEW_AGENT_DEFAULTS,
    );
    expect(fixed).toMatchObject({ model: "claude-sonnet-5-5", brainModel: null, brainEffort: null });
    // Callers with a default of their own (scripts, evals) keep it: only `auto` makes the brain settings automatic.
    const own = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Bia", handle: "bia" },
      { model: "claude-haiku-5-5" },
    );
    expect(own).toMatchObject({ model: "claude-haiku-5-5", brainModel: null, brainEffort: null });
  });
});

describe("a run of an agent on Automático", () => {
  const judgeAnswers = (tier: { current: string }) => (kind: string, id: string) =>
    kind === "auto_model" ? (id === "tier" ? tier.current : "high") : undefined;

  test("asks once, thinks with the chosen model and effort, bills and records it; a resume keeps it", async () => {
    const tier = { current: "large" };
    f = await setup({
      askUser: true,
      judge: judgeAnswers(tier),
      reply: (req) => {
        const last = JSON.stringify(req.messages.at(-1)?.content);
        if (last.includes("tool_result")) return { chunks: ["Pronto."] };
        return {
          chunks: [],
          toolUses: [
            {
              name: "ask_user",
              input: {
                why: "I need a person's answer before I go on: this decides what I change next.",
                question: "Qual ambiente?",
                choices: ["staging", "production"],
              },
            },
          ],
        };
      },
    });
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: AUTO_MODEL });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev faz o deploy da cobrança",
    });
    await drainOutbox(f.db, f.handlers);

    const first = f.provider.calls[0]?.request;
    expect(first?.model).toBe("claude-opus-5-5");
    expect(first?.effort).toBe("high");
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, f.agent.id));
    expect(run?.status).toBe("waiting_input");
    expect((run?.transcript as { autoModel?: unknown } | null)?.autoModel).toMatchObject({
      tier: "large",
      effort: "high",
      apiModel: "claude-opus-5-5",
      source: "judge",
    });
    const contexts = await f.db
      .select()
      .from(schema.agentRunSteps)
      .where(eq(schema.agentRunSteps.kind, "context"))
      .orderBy(asc(schema.agentRunSteps.seq));
    expect(contexts.find((s) => s.data.autoModel)?.data.autoModel).toMatchObject({
      tier: "large",
      effort: "high",
      brain: "model",
      model: "claude-opus-5-5",
      source: "judge",
    });
    // The operator's trace of the run says how the judge came out, never more.
    const trace = await operatorRunTrace(f.db, contexts[0]?.runId ?? "", { limit: 200, secret: SECRET });
    expect(trace?.steps.find((s) => s.autoModel)?.autoModel).toEqual({
      source: "judge",
      tier: "large",
      effort: "high",
    });
    expect(trace?.steps.filter((s) => s.kind !== "context").every((s) => !s.autoModel && !s.toolGroupsSource)).toBe(
      true,
    );
    // The usage is the chosen model's (priced and reserved at it), as for any agent.
    const usage = await f.db
      .select()
      .from(schema.usageRecords)
      .where(and(eq(schema.usageRecords.agentId, f.agent.id), eq(schema.usageRecords.kind, "agent")));
    expect(usage.map((u) => [u.model, u.requestedModel])).toEqual([["claude-opus-5-5", "claude-opus-5-5"]]);

    // The judge would say small now: the resumed run keeps its model and isn't asked again.
    tier.current = "small";
    const [q] = await f.db.select().from(schema.agentQuestions);
    await answerQuestion({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, q?.id ?? "", { choice: "staging" });
    await drainOutbox(f.db, f.handlers);
    expect(f.provider.calls.at(-1)?.request.model).toBe("claude-opus-5-5");
    expect(f.provider.calls.at(-1)?.request.effort).toBe("high");
    const asked = (f.context.judge as ReturnType<typeof createFakeJudge>).calls.filter((c) => c.kind === "auto_model");
    expect(asked).toHaveLength(1);

    // A new run here within the hour keeps the conversation's model: a medium one would read it all uncached.
    tier.current = "medium";
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev obrigado!",
    });
    await drainOutbox(f.db, f.handlers);
    expect(f.provider.calls.at(-1)?.request).toMatchObject({ model: "claude-opus-5-5", effort: "high" });
  });

  test("a conversation keeps its model for the hour: a sure, bigger tier upgrades it, medium waits, small goes", async () => {
    const tier = { current: "medium" };
    f = await setup({ judge: judgeAnswers(tier), reply: () => ({ chunks: ["Oi!"] }) });
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: AUTO_MODEL });
    const ask = async (body: string) => {
      await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });
      await drainOutbox(f.db, f.handlers);
      return f.provider.calls.at(-1)?.request.model;
    };
    expect(await ask("@dev revisa o PR")).toBe("claude-sonnet-5-5");
    tier.current = "large";
    expect(await ask("@dev agora refatora a cobrança toda")).toBe("claude-opus-5-5");
    tier.current = "medium";
    expect(await ask("@dev e o teste?")).toBe("claude-opus-5-5");
    tier.current = "small";
    expect(await ask("@dev valeu")).toBe("claude-haiku-5-5");
    const steps = await f.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.kind, "context"));
    const kept = steps
      .map((s) => s.data.autoModel as { source?: string } | undefined)
      .filter((a) => a?.source === "conversation");
    expect(kept).toEqual([expect.objectContaining({ tier: "large", model: "claude-opus-5-5" })]);
    tier.current = "large";
    expect(await ask("@dev refatora o resto")).toBe("claude-opus-5-5");
    // The hour runs from when the judge chose, however recent the run that kept it.
    const hoursAgo = Date.now() - 2 * 3600_000;
    await f.db.update(schema.agentRuns).set({
      transcript: sql`jsonb_set(${schema.agentRuns.transcript}, '{autoModel,chosenAt}', to_jsonb(${hoursAgo}::bigint))`,
    });
    tier.current = "medium";
    expect(await ask("@dev oi de novo")).toBe("claude-sonnet-5-5");
  });

  test("a quick turn (small tier, low effort) is told to answer from what it has; any other turn is not", async () => {
    const answer = { tier: "small", effort: "low" };
    f = await setup({
      judge: (kind, id) => (kind === "auto_model" ? (id === "tier" ? answer.tier : answer.effort) : undefined),
      reply: () => ({ chunks: ["Oi!"] }),
    });
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: AUTO_MODEL });
    const ask = async (body: string) => {
      await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });
      await drainOutbox(f.db, f.handlers);
      return systemText(f.provider.calls.at(-1)?.request.system ?? "");
    };
    expect(await ask("@dev oi")).toContain(QUICK_TURN_NOTE);
    answer.effort = "high";
    expect(await ask("@dev oi de novo")).not.toContain("# A quick turn");
    answer.tier = "medium";
    answer.effort = "low";
    expect(await ask("@dev revisa o PR")).not.toContain("# A quick turn");
  });

  test("the judge fails: the run still answers, on the medium tier with medium effort, and says why", async () => {
    f = await setup({
      judge: (kind) => {
        if (kind === "auto_model") throw new Error("judge down");
        return undefined;
      },
      reply: () => ({ chunks: ["Oi!"] }),
    });
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: AUTO_MODEL });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
    await drainOutbox(f.db, f.handlers);
    expect(f.provider.calls[0]?.request).toMatchObject({ model: "claude-sonnet-5-5", effort: "medium" });
    const steps = await f.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.kind, "context"));
    expect(steps.find((s) => s.data.autoModel)?.data.autoModel).toMatchObject({
      tier: "medium",
      model: "claude-sonnet-5-5",
      source: "error",
      reason: "The judge failed: medium tier, medium effort.",
    });
  });

  test("an agent with an OpenAI key picks from OpenAI's line", async () => {
    f = await setup({ judge: judgeAnswers({ current: "small" }), reply: () => ({ chunks: ["ok"] }) });
    const key = await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
      provider: "openai",
      label: "oa",
      apiKey: "sk-test-openai-key-1234567890",
    });
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: AUTO_MODEL, credentialId: key.id });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
    await drainOutbox(f.db, f.handlers);
    expect(f.provider.calls).toHaveLength(0);
    expect(f.openaiProvider.calls[0]?.request).toMatchObject({ model: "gpt-6-luna", effort: "high" });
  });

  test("a workspace whose only key is DeepSeek's: an agent without a key of its own picks from DeepSeek's line", async () => {
    f = await setup({ judge: judgeAnswers({ current: "large" }), reply: () => ({ chunks: ["ok"] }) });
    await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
    await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
      provider: "deepseek",
      label: "ds",
      apiKey: "sk-deepseek-test-1234567890",
      makeDefault: true,
    });
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: AUTO_MODEL, credentialId: null });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
    await drainOutbox(f.db, f.handlers);
    expect(f.provider.calls[0]).toMatchObject({
      apiKey: "sk-deepseek-test-1234567890",
      request: { model: "deepseek-v4-pro", effort: "high" },
    });
  });

  test("a workspace on an OpenRouter key: the tier's model is the one it chose in Settings", async () => {
    f = await setup({ judge: judgeAnswers({ current: "large" }), reply: () => ({ chunks: ["ok"] }) });
    setOpenRouterModels(parseOpenRouterModels(fixture));
    await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
    const keyCheck = (async () => new Response("{}")) as unknown as typeof fetch;
    await createCredential(
      f.db,
      f.keyWrapper,
      f.owner.id,
      f.org.id,
      { provider: "openrouter", label: "or", apiKey: "or-test-key-12345678", makeDefault: true },
      { fetch: keyCheck },
    );
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: AUTO_MODEL, credentialId: null });
    await expect(
      updateOrgSettings(f.db, f.owner.id, f.org.id, { autoModels: { openrouter: { large: "claude-opus-5-5" } } }),
    ).rejects.toBeInstanceOf(ValidationError);
    const saved = await updateOrgSettings(f.db, f.owner.id, f.org.id, {
      autoModels: { openrouter: { large: "anthropic/claude-sonnet-5.5", small: "tencent/hy3-preview" } },
    });
    expect(saved.autoModels).toEqual({
      openrouter: { large: "anthropic/claude-sonnet-5.5", small: "tencent/hy3-preview" },
    });
    // Null puts a tier back on the default; the others stay.
    const cleared = await updateOrgSettings(f.db, f.owner.id, f.org.id, {
      autoModels: { openrouter: { small: null } },
    });
    expect(cleared.autoModels).toEqual({ openrouter: { large: "anthropic/claude-sonnet-5.5" } });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
    await drainOutbox(f.db, f.handlers);
    expect(f.provider.calls[0]).toMatchObject({
      apiKey: "or-test-key-12345678",
      request: { model: "anthropic/claude-sonnet-5.5", effort: "high" },
    });
  });

  test("OpenRouter's list not read yet: the run waits it out on its OpenRouter key, never on another provider's model", async () => {
    f = await setup({ judge: judgeAnswers({ current: "large" }), reply: () => ({ chunks: ["ok"] }) });
    await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
    const keyCheck = (async () => new Response("{}")) as unknown as typeof fetch;
    const key = await createCredential(
      f.db,
      f.keyWrapper,
      f.owner.id,
      f.org.id,
      { provider: "openrouter", label: "or", apiKey: "or-test-key-12345678", makeDefault: true },
      { fetch: keyCheck },
    );
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: AUTO_MODEL, credentialId: key.id });
    // Summaries on that key wait for the list too.
    await expect(cheapModelForOrg(f.db, f.org.id, { anthropic: "claude-haiku-5-5" })).rejects.toMatchObject({
      retryable: true,
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
    await drainOutbox(f.db, f.handlers);
    const run = async () =>
      (await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, f.agent.id)))[0];
    expect(f.provider.calls).toHaveLength(0);
    expect(await run()).toMatchObject({ status: "running", error: null });
    // The next attempt has the list: the tier the judge chose, on OpenRouter's line.
    setOpenRouterModels(parseOpenRouterModels(fixture));
    await drainOutbox(f.db, f.handlers, { now: new Date(Date.now() + 60_000) });
    expect(f.provider.calls[0]).toMatchObject({
      apiKey: "or-test-key-12345678",
      request: { model: "~anthropic/claude-sonnet-latest", effort: "high" },
    });
    expect((await run())?.status).toBe("done");
    expect(await cheapModelForOrg(f.db, f.org.id, { anthropic: "claude-haiku-5-5" })).toBe(
      "~deepseek/deepseek-flash-latest",
    );
  });

  test("an agent on Automático with a workspace endpoint's key thinks with its checked model, never no_ai", async () => {
    f = await setup({
      judge: judgeAnswers({ current: "medium" }),
      // The admin's test calls ask for the check's tool; the run itself just answers.
      reply: (request) =>
        request.tools?.some((tool) => tool.name === "report_status")
          ? request.model.endsWith(":good")
            ? { chunks: [], toolUses: [{ name: "report_status", input: { ok: true } }] }
            : { chunks: ["I can't call tools."] }
          : { chunks: ["ok"] },
    });
    const key = await createCredential(
      f.db,
      f.keyWrapper,
      f.owner.id,
      f.org.id,
      {
        provider: "custom",
        label: "GW",
        apiKey: "gw-key-1234567",
        endpoint: {
          style: "openai",
          baseURL: "https://gw.example/v1",
          models: [{ id: "broken" }, { id: "good" }],
        },
      },
      { net: { allowPrivate: true } },
    );
    // The admin's test calls: `broken` never calls a tool, `good` does — the model Automático must pick.
    await checkEndpoint(f.db, f.gateway, f.owner.id, f.org.id, key.id);
    // An agent saved before an endpoint pinned a model for Automático (`endpointModel` in `agents.ts`), written as the
    // row keeps it: `auto` with the endpoint's key. It used to resolve to the Anthropic line, which this key can't call,
    // and the run failed as no_ai before any model call.
    await f.db
      .update(schema.agents)
      .set({ model: AUTO_MODEL, credentialId: key.id })
      .where(eq(schema.agents.id, f.agent.id));
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
    await drainOutbox(f.db, f.handlers);

    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, f.agent.id));
    expect(run).toMatchObject({ status: "done", error: null });
    // The endpoint's checked model, on the endpoint's own key and address.
    const sent = f.provider.calls.at(-1);
    expect(sent?.request.model).toBe(customModelId(key.id, "good"));
    expect(sent?.apiKey).toBe("gw-key-1234567");
    expect(sent?.endpoint).toEqual({ style: "openai", baseURL: "https://gw.example/v1" });
    expect((run?.transcript as { autoModel?: unknown } | null)?.autoModel).toMatchObject({
      tier: "medium",
      apiModel: customModelId(key.id, "good"),
    });
  });

  test("an agent with no key of its own on a workspace endpoint picks one of that endpoint's models too", async () => {
    f = await setup({ judge: judgeAnswers({ current: "small" }), reply: () => ({ chunks: ["ok"] }) });
    const key = await createCredential(
      f.db,
      f.keyWrapper,
      f.owner.id,
      f.org.id,
      {
        provider: "custom",
        label: "GW",
        apiKey: "gw-key-1234567",
        endpoint: { style: "openai", baseURL: "https://gw.example/v1", models: [{ id: "llama-4" }] },
        makeDefault: true,
      },
      { net: { allowPrivate: true } },
    );
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: AUTO_MODEL, credentialId: null });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
    await drainOutbox(f.db, f.handlers);
    // The workspace's own endpoint key, read the way `orgModelProvider` read the provider from it.
    expect(f.provider.calls.at(-1)?.request.model).toBe(customModelId(key.id, "llama-4"));
    expect(f.provider.calls.at(-1)?.apiKey).toBe("gw-key-1234567");
  });

  test("with no default key, the workspace's newest key being an endpoint's: one of that endpoint's models", async () => {
    f = await setup({ judge: judgeAnswers({ current: "small" }), reply: () => ({ chunks: ["ok"] }) });
    // The fixture's catalog key is older, and neither is the default.
    await f.db
      .update(schema.providerCredentials)
      .set({ createdAt: new Date("2026-01-01T00:00:00Z") })
      .where(eq(schema.providerCredentials.id, f.credential.id));
    const key = await createCredential(
      f.db,
      f.keyWrapper,
      f.owner.id,
      f.org.id,
      {
        provider: "custom",
        label: "GW",
        apiKey: "gw-key-1234567",
        endpoint: { style: "openai", baseURL: "https://gw.example/v1", models: [{ id: "llama-4" }] },
      },
      { net: { allowPrivate: true } },
    );
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: AUTO_MODEL, credentialId: null });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
    await drainOutbox(f.db, f.handlers);
    expect(f.provider.calls.at(-1)?.request.model).toBe(customModelId(key.id, "llama-4"));
    expect(f.provider.calls.at(-1)?.apiKey).toBe("gw-key-1234567");
  });

  test("an agent without auto never asks the judge about its model", async () => {
    f = await setup({ judge: judgeAnswers({ current: "large" }), reply: () => ({ chunks: ["ok"] }) });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
    await drainOutbox(f.db, f.handlers);
    expect(f.provider.calls[0]?.request.model).toBe("claude-sonnet-5-5");
    // No effort set: high, never the API's own default (medium on some models).
    expect(f.provider.calls[0]?.request.effort).toBe("high");
    const judge = f.context.judge as ReturnType<typeof createFakeJudge>;
    expect(judge.calls.some((c) => c.kind === "auto_model")).toBe(false);
  });

  test("a fixed model on a key thinks at the agent's effort, without asking the judge", async () => {
    f = await setup({ judge: judgeAnswers({ current: "large" }), reply: () => ({ chunks: ["ok"] }) });
    await f.db.update(schema.agents).set({ brainEffort: "max" }).where(eq(schema.agents.id, f.agent.id));
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
    await drainOutbox(f.db, f.handlers);
    // Sonnet 5.5 takes max (a model without it gets high from its adapter).
    expect(f.provider.calls[0]?.request).toMatchObject({ model: "claude-sonnet-5-5", effort: "max" });
    const judge = f.context.judge as ReturnType<typeof createFakeJudge>;
    expect(judge.calls.some((c) => c.kind === "auto_model")).toBe(false);
  });

  test("Automático on a key with a level kept from before thinks at the judge's effort, not the kept one", async () => {
    f = await setup({ judge: judgeAnswers({ current: "large" }), reply: () => ({ chunks: ["ok"] }) });
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: AUTO_MODEL });
    await f.db.update(schema.agents).set({ brainEffort: "low" }).where(eq(schema.agents.id, f.agent.id));
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
    await drainOutbox(f.db, f.handlers);
    expect(f.provider.calls[0]?.request).toMatchObject({ model: "claude-opus-5-5", effort: "high" });
  });

  test("the agent's model takes auto, and still refuses a model outside the catalog", async () => {
    f = await setup();
    const saved = await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: AUTO_MODEL });
    expect(saved.model).toBe("auto");
    await expect(updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: "gpt-9000" })).rejects.toBeInstanceOf(
      ValidationError,
    );
  });
});
