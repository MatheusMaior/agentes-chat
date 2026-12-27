import { describe, expect, test } from "bun:test";
import type { AgentBrain, Credential, MachineAccount, PlanUsage } from "@agenteschat/client";
import { newAgentStart } from "@agenteschat/client/lib/agent-setup";
import { setupPlanQuestion } from "@agenteschat/client/lib/audience";
import { CURSOR_KEY_PLAN, geminiPersonal, planOf, planReplies, signInKey } from "@agenteschat/client/lib/plans";
import { markOf } from "@agenteschat/ui/brand/marks";
import type { TFunction } from "i18next";
import {
  type AgentAccountOption,
  accountCaption,
  accountInput,
  accountKindOf,
  accountPickerState,
  accountRow,
  accountRowAct,
  accountSaved,
  accountToast,
  advancedResetInput,
  agentAccountSub,
  agentAccounts,
  agentChain,
  beforeKeyChange,
  chosenAi,
  existingNotes,
  existingRows,
  haveLayout,
  keyEnding,
  modelInput,
  modelRows,
  modelSections,
  newAgentAi,
  newAgentChoice,
  orderMoves,
  ownAccountRows,
  pickedAi,
  selectedAgentAccount,
  setupWords,
  switchOtherAgents,
  takenFrom,
  thinkingUsage,
} from "../../src/features/ai/logic";
import { translator } from "./fixtures";

const usage = (used: number): PlanUsage => ({
  windows: [{ kind: "five_hour", usedPercent: used }],
  source: "turn",
  at: "2026-10-27T12:00:00.000Z",
});

const account = (id: string, over: Partial<MachineAccount> = {}): MachineAccount => ({
  id,
  kind: "claude_code",
  label: id,
  email: null,
  plan: "max",
  status: "active",
  ownerId: "u1",
  ownerName: "Walter Nogueira",
  mine: true,
  usedBy: [],
  usage: null,
  provider: null,
  keyHint: null,
  ...over,
});

type View = Pick<AgentBrain, "accounts" | "account" | "ownSignIn" | "ownUsage">;

describe("the agent's AI", () => {
  test("only a plan brain has accounts to pick", () => {
    expect(accountKindOf("claude_code")).toBe("claude_code");
    expect(accountKindOf("codex")).toBe("codex");
    expect(accountKindOf("model")).toBeNull();
    expect(accountKindOf(undefined)).toBeNull();
  });

  test("its page lists its owner's accounts of that kind, to an admin too, and someone else's only while it's this agent's", () => {
    const view: View = {
      account: "theirs-now",
      ownSignIn: false,
      ownUsage: {},
      accounts: [
        account("mine"),
        account("codex", { kind: "codex" }),
        account("theirs", { mine: false, ownerId: "u2" }),
        account("theirs-now", { mine: false, ownerId: "u2" }),
      ],
    };
    const owner = { ...view, canUsePlans: true };
    expect(agentAccounts(owner, "claude_code", "u1").map((a) => a.id)).toEqual(["mine", "theirs-now"]);
    expect(agentAccounts(owner, "codex", "u1").map((a) => a.id)).toEqual(["codex"]);
    // An admin of u1's agent: u1's, never their own.
    const admin = { ...view, account: null, canUsePlans: false };
    expect(agentAccounts(admin, "claude_code", "u1").map((a) => a.id)).toEqual(["mine"]);
  });

  test("who may use other people's plans sees a teammate's too, never one another agent has (ADR 0059 §3)", async () => {
    const t = await translator("pt-BR");
    const view = {
      account: null,
      ownSignIn: false,
      ownUsage: {},
      canUsePlans: false,
      canUseOthersPlans: true,
      accounts: [
        account("owners"),
        account("bias", { mine: false, ownerId: "u2", ownerName: "Bia" }),
        account("busy", { mine: false, ownerId: "u3", usedBy: ["Theo"] }),
        account("all", { mine: false, ownerId: "u3", usedBy: ["Theo"], shared: true }),
        account("out", { mine: false, ownerId: "u3", status: "signed_out" }),
      ],
    };
    expect(agentAccounts(view, "claude_code", "u1", "Ada").map((a) => a.id)).toEqual(["owners", "bias", "all"]);
    expect(agentAccounts({ ...view, canUseOthersPlans: false }, "claude_code", "u1", "Ada").map((a) => a.id)).toEqual([
      "owners",
    ]);
    // Connect an AI's first rows: Bia's in one tap, its plan in its title and whose it is under it; the two only their
    // owner can give leave the list, one line under that person's group.
    const rows = existingRows(t, view, [], "Ada", "pt-BR").map((r) => [
      r.row.kind === "key" ? "key" : r.row.act,
      r.label,
      r.sub,
    ]);
    expect(rows).toContainEqual(["use", "bias · Max", "De Bia"]);
    expect(rows.filter(([act]) => act === "locked")).toHaveLength(0);
    expect(existingNotes(t, view, [])).toEqual([
      { key: "owner:u3", text: "Mais 2 contas de Walter que só Walter pode dar." },
    ]);
  });

  test("the usage shown is its account's, or the computer's own sign-in's only where that thinks for it", () => {
    const base: View = { account: "a1", ownSignIn: true, ownUsage: { claude_code: usage(40) }, accounts: [] };
    expect(thinkingUsage({ ...base, accounts: [account("a1", { usage: usage(90) })] }, "claude_code")).toEqual(
      usage(90),
    );
    expect(thinkingUsage({ ...base, accounts: [account("a1")] }, "claude_code")).toBeUndefined();
    expect(thinkingUsage({ ...base, account: null }, "claude_code")).toEqual(usage(40));
    expect(thinkingUsage({ ...base, account: null, ownSignIn: false }, "claude_code")).toBeUndefined();
    expect(thinkingUsage({ ...base, account: null }, "codex")).toBeUndefined();
  });

  test("picking an account another agent thinks with takes it from that one, unless it is for all of them", () => {
    expect(takenFrom(account("a", { usedBy: ["Infra"] }), "Dev")).toEqual(["Infra"]);
    expect(takenFrom(account("a", { usedBy: ["Dev"] }), "Dev")).toEqual([]);
    expect(takenFrom(account("a", { usedBy: ["Infra"], shared: true }), "Dev")).toEqual([]);
  });

  test("its words: whom the agent answers in each state and on which plan, the plan's terms behind the ⓘ", async () => {
    const en = await translator("en");
    const pt = await translator("pt-BR");
    const says = (t: TFunction, on: boolean, over: Partial<Parameters<typeof planReplies>[1]> = {}) =>
      planReplies(t, { on, agent: "Ada", brain: "claude_code", plan: "max", ...over });
    expect(says(en, false)).toEqual({
      line: "Ada answers only you, on your Claude plan.",
      about: "About the plan's terms",
      text: "Claude plans are for personal use. Letting other people use yours is a gray area in Claude's terms.",
    });
    expect(says(en, true).line).toBe("Ada answers anyone who can talk to her, on your Claude plan.");
    expect(says(pt, false)).toEqual({
      line: "A Ada só atende você, pelo seu plano do Claude.",
      about: "Sobre os termos do plano",
      text: "Os planos do Claude são para uso pessoal. Deixar outras pessoas usarem o seu é uma zona cinzenta nos termos do Claude.",
    });
    expect(says(pt, true).line).toBe("A Ada atende quem pode falar com ela, pelo seu plano do Claude.");
    // A Grok plan (ADR 0142): the same note, in Grok's name.
    expect(says(en, false, { brain: "grok", plan: null })).toEqual({
      line: "Ada answers only you, on your Grok plan.",
      about: "About the plan's terms",
      text: "Grok plans are for personal use. Letting other people use yours is a gray area in Grok's terms.",
    });
    expect(says(pt, false, { brain: "grok", plan: null }).text).toBe(
      "Os planos do Grok são para uso pessoal. Deixar outras pessoas usarem o seu é uma zona cinzenta nos termos do Grok.",
    );
    // A Gemini Enterprise seat (ADR 0143): a seat's usual words; a personal plan has Google's warning, said plainly.
    expect(says(en, false, { brain: "antigravity", plan: "enterprise" }).line).toBe(
      "Ada answers only you, on your Gemini seat.",
    );
    expect(pt("connectAi.plan.gemini.warning")).toBe(
      "O Google diz que usar um plano pessoal do Gemini dentro de outros apps pode suspender a conta. Para não correr esse risco, use uma chave de API do Gemini ou o Gemini Enterprise.",
    );
    expect(geminiPersonal({ provider: "enterprise" })).toBe(false);
    expect(geminiPersonal(undefined)).toBe(true);
    expect(says(pt, true, { agent: "Theo" }).line).toBe(
      "O Theo atende quem pode falar com ele, pelo seu plano do Claude.",
    );
    // Every agent of a plan's panel.
    expect([false, true].map((on) => says(en, on, { agent: null }).line)).toEqual([
      "They answer only you, on your Claude plan.",
      "They answer anyone who can talk to them, on your Claude plan.",
    ]);
    expect([false, true].map((on) => says(pt, on, { agent: null }).line)).toEqual([
      "Só atendem você, pelo seu plano do Claude.",
      "Atendem quem pode falar com eles, pelo seu plano do Claude.",
    ]);
    // ChatGPT's plan, a seat, a coding plan by its name in its maker's words.
    expect(says(en, false, { brain: "codex", plan: null }).line).toBe("Ada answers only you, on your ChatGPT plan.");
    expect(says(en, false, { plan: "Team" })).toMatchObject({
      line: "Ada answers only you, on your Claude seat.",
      text: "Each Claude seat is for one person. Letting other people use yours is a gray area in Claude's terms.",
    });
    expect(says(pt, false, { plan: "team" }).line).toBe("A Ada só atende você, pelo seu assento do Claude.");
    const glm = planOf("zai");
    expect(says(en, true, { coding: glm })).toMatchObject({
      line: "Ada answers anyone who can talk to her, on your GLM Coding plan.",
      text: "Z.ai says the plan is for its subscriber only. Letting other people use yours is a gray area in Z.ai's terms.",
    });
    expect(says(pt, false, { coding: glm }).line).toBe("A Ada só atende você, pelo seu plano GLM Coding.");
    // The phone's header over it.
    expect([en("mobile.ai.audience", { context: "female" }), pt("mobile.ai.audience", { context: "female" })]).toEqual([
      "Who she answers",
      "Quem ela atende",
    ]);
  });

  test("an account at its limit says so on its own line, in the usage words; picked, the agent's AI says it waits", async () => {
    const t = await translator("pt-BR");
    const row = (u: PlanUsage | null) =>
      accountRow(t, { login: account("c", { usage: u }), usedBy: [], also: false }, "Ada", "pt-BR");
    expect(row(usage(100)).below).toBe("No limite");
    expect("below" in row(usage(10))).toBe(false);
    expect("below" in row(null)).toBe(false);
    expect(t("agentPage.work.brain.v2.fullWait", { name: "Ada", context: "female" })).toBe(
      "No limite, a Ada espera o plano renovar.",
    );
    const screen = await Bun.file(new URL("../../src/features/ai/AgentAiScreen.tsx", import.meta.url).pathname).text();
    expect(screen).toContain('? t("agentPage.work.brain.v2.fullWait", g)');
  });

  test("Connect an AI starts with what the person already has: the free account, those other agents use, a workspace key, someone else's locked", async () => {
    const t = await translator("pt-BR");
    const key = (id: string, revokedAt: string | null = null): Credential => ({
      id,
      provider: "anthropic",
      label: "Claude da Acme",
      keyHint: "7f2a",
      createdAt: "2026-10-01T00:00:00.000Z",
      revokedAt,
    });
    const view = {
      account: "ada",
      accounts: [
        account("pessoal", { label: "Claude Pessoal", named: true, email: "walter@acme.com.br", usedBy: ["Atlas"] }),
        account("plus", {
          kind: "codex",
          label: "ChatGPT Plus",
          plan: "plus",
          email: "walt@gmail.com",
          usedBy: ["Atlas"],
        }),
        account("team", { label: "Claude Team", plan: "team", email: "team@example.com" }),
        // Her own login, signed out: signed in again from its row.
        account("ada", { email: "ada@acme.com", status: "signed_out", usedBy: ["Ada"] }),
        account("joao", { label: "Claude Max", ownerId: "u2", ownerName: "João Silva", mine: false }),
      ],
    };
    const rows = existingRows(t, view, [key("k1"), key("k2", "2026-10-20T00:00:00.000Z")], "Ada", "pt-BR");
    expect(
      rows.map((r) => [r.row.kind === "key" ? "key" : r.row.act, r.label, r.sub, "below" in r ? r.below : null]),
    ).toEqual([
      // Each by the name its owner gave it, else its email; the email under a given name, then the plan.
      ["use", "team@example.com", "Team", null],
      ["also", "Claude Pessoal", "walter@acme.com.br · Max · Também usada por Atlas", null],
      ["also", "walt@gmail.com", "Plus · Também usada por Atlas", null],
      ["again", "ada@acme.com", "Max · Sessão encerrada, entre de novo", null],
      ["key", "Claude da Acme", "Claude · termina em 7f2a", "Pago por uso. Conta no orçamento da Ada."],
    ]);
    expect(existingNotes(t, view, [])).toEqual([
      { key: "owner:u2", text: "Mais 1 conta de João que só João pode dar." },
    ]);
  });

  test("its model: Automático, then every model of its plan with what it's sold as, the one it runs checked", async () => {
    const t = await translator("pt-BR");
    const claude: AgentBrain["options"][number] = {
      kind: "claude_code",
      available: true,

      models: [
        { value: "opus", label: "Opus 5.5" },
        { value: "sonnet", label: "Sonnet 5.5", recommended: true },
        { value: "haiku", label: "Haiku 5.5" },
      ],
      defaultModel: "sonnet",
    };
    const view = (effectiveModel: string) => ({ brain: "claude_code" as const, effectiveModel, options: [claude] });
    const go = modelRows(t, view("deepseek-v4.1-flash"), planOf("opencode"));
    // Automatic and the 32 models of Go's list.
    expect(go).toHaveLength(33);
    expect(go[0]).toEqual({
      value: "auto",
      label: "Automático",
      sub: "Escolhe o modelo e o esforço para cada tarefa",
      checked: false,
    });
    expect(go.slice(1, 4).map((r) => [r.value, r.label, r.maker])).toEqual([
      ["sonnet", "MiniMax M3", "minimax"],
      ["minimax-m3.1-flash", "MiniMax M3.1 Flash", "minimax"],
      ["haiku", "Claude Haiku 5.5", "anthropic"],
    ]);
    // What it's sold as, and what the plan's account must allow first (read out with its name).
    expect(go.filter((r) => r.checked)).toEqual([
      {
        value: "deepseek-v4.1-flash",
        label: "DeepSeek V4.1 Flash",
        sub: "Econômico",
        note: "Precisa da região Global no OpenCode.",
        needs: "globalRegion",
        maker: "deepseek",
        checked: true,
      },
    ]);
    // A list per maker after Automático's, as the web groups them.
    const sections = modelSections(go);
    expect(sections.map((s) => s.maker ?? null)).toEqual([
      null,
      "minimax",
      "anthropic",
      "zai",
      "moonshot",
      "Alibaba",
      "deepseek",
      "Xiaomi",
      "openai",
      "gemini",
      "xAI",
      "Meituan",
      "Tencent",
      "StepFun",
      "Meta",
      "Reflection",
      "OpenCode",
    ]);
    expect(sections[0]?.rows.map((r) => r.label)).toEqual(["Automático"]);
    // Every maker beside its own mark, never a letter.
    expect(sections.slice(1).filter((s) => !markOf(s.maker))).toEqual([]);
    // A model that trains on what it's sent: its provider does, said behind the row's ⓘ.
    expect(go.find((r) => r.value === "iceman-contributor-free")?.note).toBe(
      "Grátis. O provedor pode usar os pedidos para treinar o modelo. Ligue a permissão no OpenCode.",
    );
    expect(sections.flatMap((s) => s.rows)).toEqual(go);
    expect(modelSections(modelRows(t, view("k3-256k"), planOf("kimi")))).toHaveLength(1);
    // On Claude's sign-in: its aliases; a plan's model kept from before runs Sonnet there.
    const own = modelRows(t, view("deepseek-v4.1-flash"), undefined);
    expect(own.map((r) => r.label)).toEqual(["Automático", "Opus 5.5", "Sonnet 5.5", "Haiku 5.5"]);
    expect(own.find((r) => r.checked)?.label).toBe("Sonnet 5.5");
    // An alias the plan leaves out runs its main model.
    expect(modelRows(t, view("opus"), planOf("zai")).find((r) => r.checked)?.label).toBe("GLM-5.3");
    // OpenCode (ADR 0132): the models its CLI listed, the free ones marked Grátis.
    const opencode: AgentBrain["options"][number] = {
      kind: "opencode",
      available: true,
      models: [
        { value: "opencode/big-pickle", label: "Big Pickle", free: true },
        { value: "opencode/glm-5.3", label: "glm-5.3" },
      ],
      defaultModel: null,
    };
    const oc = modelRows(
      t,
      { brain: "opencode", effectiveModel: "opencode/big-pickle", options: [opencode] },
      undefined,
    );
    expect(oc.map((r) => [r.label, r.sub ?? null, r.checked])).toEqual([
      ["Automático", "Escolhe o modelo e o esforço para cada tarefa", false],
      ["Big Pickle", "Grátis", true],
      ["glm-5.3", null, false],
    ]);
    // An OpenCode key: the computer listed its CLI's models with no key (the free tier), so OpenCode Go's models come
    // after them, as its CLI names them with that key. DeepSeek V4.1 Flash is there, with the region it needs.
    const keyed = modelRows(
      t,
      {
        brain: "opencode",
        effectiveModel: "opencode-go/deepseek-v4.1-flash",
        options: [opencode],
        account: "oc",
        accounts: [account("oc", { kind: "opencode", provider: "zen", keyHint: "Q7f2" })],
      },
      undefined,
    );
    expect(keyed.slice(0, 3).map((r) => r.label)).toEqual(["Automático", "Big Pickle", "glm-5.3"]);
    expect(keyed.find((r) => r.checked)).toMatchObject({
      value: "opencode-go/deepseek-v4.1-flash",
      label: "DeepSeek V4.1 Flash",
      maker: "deepseek",
      needs: "globalRegion",
    });
    expect(keyed).toHaveLength(3 + 32);
  });

  test("picking a model saves as the web does: Automático picks the effort too, a fixed one keeps the effort", () => {
    const options: AgentBrain["options"] = [
      { kind: "claude_code", available: true, models: [], defaultModel: "sonnet" },
    ];
    const view = (effort: AgentBrain["effort"]) => ({ brain: "claude_code" as const, options, effort });
    expect(modelInput("auto", view(null))).toEqual({ model: "auto", effort: "auto" });
    expect(modelInput("k3-256k", view("auto"))).toEqual({ model: "k3-256k" });
    expect(modelInput("k3-256k", view("high"))).toEqual({ model: "k3-256k" });
    // The brain's default is stored as none.
    expect(modelInput("sonnet", view("low"))).toEqual({ model: null });
  });

  test("an account of another plan starts on that plan's default model, Automático staying; the same plan, only the account", () => {
    const opencode = account("oc", { provider: "opencode", keyHint: "Ex2b" });
    const claude = account("cl");
    const view = (effectiveModel: string, current: string | null = "oc") => ({
      brain: "claude_code" as const,
      account: current,
      accounts: [opencode, claude, account("oc2", { provider: "opencode" })],
      effectiveModel,
    });
    // OpenCode's DeepSeek doesn't run on Claude: Claude's own default.
    expect(accountInput(view("deepseek-v4.1-flash"), claude)).toEqual({ account: "cl", model: null });
    expect(accountInput(view("deepseek-v4.1-flash"), null)).toEqual({ account: null, model: null });
    expect(accountInput(view("auto"), claude)).toEqual({ account: "cl", model: "auto" });
    // Another key of the same plan keeps the model.
    expect(accountInput(view("deepseek-v4.1-flash"), account("oc2", { provider: "opencode" }))).toEqual({
      account: "oc2",
    });
    expect(accountInput(view("opus", null), claude)).toEqual({ account: "cl" });
  });

  test("an account of another plan says what thinks now, its model changed with it; one of the same plan, the account", async () => {
    const t = await translator("pt-BR");
    const options: AgentBrain["options"] = [
      {
        kind: "claude_code",
        available: true,

        models: [
          { value: "opus", label: "Opus" },
          { value: "sonnet", label: "Sonnet", recommended: true },
        ],
        defaultModel: "sonnet",
      },
    ];
    const opencode = account("oc", { provider: "opencode", label: "Plano", keyHint: "Ex2b" });
    const work = account("cl2", { label: "Trabalho", named: true });
    const opus = {
      brain: "claude_code" as const,
      effectiveModel: "opus",
      options,
      accounts: [account("cl", { label: "Pessoal" }), work, opencode],
      account: "cl",
    };
    // What the save returned: on OpenCode Go, the plan's default model.
    const saved = (account: string | null) => ({ ...opus, account, effectiveModel: "sonnet" });
    expect(accountSaved(t, "Ada", opencode, accountInput(opus, opencode), saved("oc"))).toBe(
      "Ada · MiniMax M3 pelo OpenCode Go",
    );
    // Back to the computer's own sign-in: Claude's default.
    expect(accountSaved(t, "Ada", null, accountInput(saved("oc"), null), saved(null))).toBe(
      "Ada · Sonnet pelo plano do Claude",
    );
    // The same plan keeps the model: the account, or the computer's own sign-in as the account the agents share.
    expect(accountSaved(t, "Ada", work, accountInput(opus, work), { ...opus, account: "cl2" })).toBe("Ada · Trabalho");
    expect(accountSaved(t, "Ada", null, accountInput(opus, null), { ...opus, account: null })).toBe(
      "Ada · a conta que os seus agentes dividem",
    );
    const save = await Bun.file(new URL("../../src/features/ai/useSaveBrain.ts", import.meta.url).pathname).text();
    // Said once the server answers, unless a newer pick of the same is on its way (its own toast speaks).
    expect(save).toContain(
      'if (newest(input) && done !== null)\n        toast({\n          title: typeof done === "string" ? done : done(saved),',
    );
  });

  test("only one row is checked from the tap through the save, also when leaving the computer's own login", () => {
    const own = { brain: "claude_code", account: null } as const;
    const api = { brain: "model", account: null } as const;
    const key = { key: "key:work" };
    const plan = { account: "plan" };
    expect(selectedAgentAccount(own, null, {}, null)).toEqual({ account: null });
    expect(selectedAgentAccount(own, null, {}, key)).toEqual(key);
    expect(selectedAgentAccount(api, key.key, {}, null)).toEqual(key);
    expect(selectedAgentAccount(api, key.key, {}, plan)).toEqual(plan);
    expect(selectedAgentAccount(api, key.key, plan, null)).toEqual(plan);
    expect(selectedAgentAccount(api, key.key, { account: null }, null)).toEqual({ account: null });
    expect(selectedAgentAccount(api, key.key, {}, null)).toEqual(key);
  });

  test("a refused key says so on its row", async () => {
    const t = await translator("pt-BR");
    const refused = account("oc", { provider: "opencode", keyHint: "Ex2b", status: "signed_out" });
    expect(accountRow(t, { login: refused, usedBy: [], also: false }, "Ada", "pt-BR").sub).toBe(
      "A chave foi recusada: troque por uma nova.",
    );
  });

  test("Usar em outros agentes says the setup as the web does: brain, the model it runs, what differs (ADR 0094)", async () => {
    const t = await translator("pt-BR");
    const claude: AgentBrain["options"][number] = {
      kind: "claude_code",
      available: true,

      models: [
        { value: "opus", label: "Opus" },
        { value: "sonnet", label: "Sonnet", recommended: true },
      ],
      defaultModel: "sonnet",
    };
    const view = {
      brain: "claude_code" as const,
      effectiveModel: "opus",
      options: [claude],
      accounts: [],
      account: null,
    };
    const now = {
      effort: "high" as const,
      speed: "standard" as const,
      contextTokens: null,
      onlyOwner: true,
    };
    expect(setupWords(t, "pt-BR", view, { now })).toBe("Opus pelo plano do Claude · Esforço alto");
    expect(setupWords(t, "pt-BR", view, { now: { ...now, speed: "fast" } })).toBe(
      "Opus pelo plano do Claude · Esforço alto · Velocidade rápida",
    );
    // On a coding plan, its own model; everything at its default says nothing more.
    const glm = { ...view, effectiveModel: "sonnet", accounts: [account("glm", { provider: "zai" })], account: "glm" };
    expect(setupWords(t, "pt-BR", glm, { now: { ...now, effort: "medium" } })).toBe("GLM-5.3 pelo GLM Coding");
    // Its Autonomia last, as on the web; one that changes only it can take it, and the toast says so.
    expect(setupWords(t, "pt-BR", { ...view, autonomy: "never" }, { now })).toBe(
      "Opus pelo plano do Claude · Esforço alto · Autonomia: Nunca perguntar",
    );
    expect(t("agentPage.work.brain.copy.withAutonomyLine", { value: t("approvalsLevel.never.title") })).toBe(
      "Nunca perguntar, como neste agente. Desligado, cada um fica com a sua.",
    );
  });

  test("Voltar ao padrão on an API key gives the effort back to the model, Automático too; nothing chosen saves none", () => {
    const base = { effort: null, speed: "standard" as const, contextTokens: null, onlyOwner: true };
    const key = { brain: "model" as const, onlyOwner: true };
    expect(advancedResetInput(key, { ...base, effort: "high", contextTokens: 400_000 }, false)).toEqual({
      contextTokens: null,
      effort: "auto",
    });
    expect(advancedResetInput(key, { ...base, effort: "high" }, true)).toEqual({ contextTokens: null, effort: "auto" });
    expect(advancedResetInput(key, base, false)).toEqual({ contextTokens: null });
    // On a computer, Medium, its default; "Automático" keeps picking its own.
    const plan = { brain: "claude_code" as const, onlyOwner: true };
    expect(advancedResetInput(plan, { ...base, effort: "high" }, false)).toEqual({
      contextTokens: null,
      effort: "medium",
    });
    expect(advancedResetInput(plan, { ...base, effort: "high" }, true)).toEqual({ contextTokens: null });

    // "Só esta conta" on goes back off; off, or not shown, it is left out.
    expect(advancedResetInput(plan, { ...base, accountPinned: true }, true)).toEqual({
      contextTokens: null,
      accountPinned: false,
    });
    expect(advancedResetInput(plan, { ...base, accountPinned: false }, true)).toEqual({ contextTokens: null });
  });

  test("Usar em outros agentes on other people's plans asks once before saving, naming every owner", async () => {
    const t = await translator("pt-BR");
    const claude = { kind: "claude_code" as const, provider: null };
    expect(setupPlanQuestion(t, claude, [])).toBeNull();
    expect(
      setupPlanQuestion(t, claude, [
        { agent: "Ada", owner: "João" },
        { agent: "Atlas", owner: "João" },
        { agent: "Lia", owner: "Bia" },
      ]),
    ).toEqual({
      title: "Usar os planos de João e Bia?",
      description: [
        "As conversas com Ada e Atlas vão usar o plano do Claude de João e os limites dele. João vai receber um e-mail avisando.",
        "As conversas com Lia vão usar o plano do Claude de Bia e os limites dele. Bia vai receber um e-mail avisando.",
      ].join("\n"),
    });
    // Asked before anything saves: Cancelar returns before the one call.
    const setup = await Bun.file(
      new URL("../../src/features/ai/AgentSetupScreen.tsx", import.meta.url).pathname,
    ).text();
    const asked = setup.indexOf("await confirmQuestion(t, setupPlanQuestion(");
    expect(asked).toBeGreaterThan(-1);
    expect(setup.indexOf("api.agents.applySetup(")).toBeGreaterThan(asked);
    expect(setup.match(/api\.agents\.applySetup\(/g)).toHaveLength(1);
  });

  test("Criar agente on the phone thinks with the last setup: the API's model and key, or a plan saved right after", async () => {
    expect(newAgentAi(null)).toEqual({
      model: "auto",
      credentialId: null,
      contextTokens: null,
      plan: null,
      connect: null,
      autonomy: undefined,
    });
    const api = { brain: "model" as const, model: "claude-opus-5-5", key: "k1", contextTokens: 400_000 };
    expect(newAgentAi(api)).toEqual({
      model: "claude-opus-5-5",
      credentialId: "k1",
      contextTokens: 400_000,
      plan: null,
      connect: null,
      autonomy: undefined,
    });
    // A model no key runs now starts on Automático, and a key the creator can't see isn't sent, as on the web.
    const runs = { ownerIsMe: true, usable: new Set(["claude-opus-5-5"]), keys: [] };
    expect(newAgentAi(newAgentStart(api, { ...runs, usable: new Set() }))).toMatchObject({
      model: "auto",
      credentialId: null,
    });
    expect(newAgentAi(newAgentStart(api, runs))).toMatchObject({ model: "claude-opus-5-5", credentialId: null });
    const screen = await Bun.file(
      new URL("../../src/features/agents/NewAgentScreen.tsx", import.meta.url).pathname,
    ).text();
    expect(screen).toContain('{ brain: "model", contextTokens: thinks.contextTokens }');
    const input = { brain: "claude_code" as const, account: "a1", model: "opus", effort: "high" as const };
    expect(
      newAgentAi({
        brain: "claude_code",
        machineId: "m1",
        computer: "MacBook",
        account: {
          id: "a1",
          label: "Claude",
          kind: "claude_code",
          email: null,
          plan: null,
          mine: true,
          provider: null,
          keyHint: null,
        },
        input,
      }),
    ).toEqual({
      model: "auto",
      credentialId: null,
      contextTokens: null,
      plan: { machineId: "m1", input },
      connect: null,
      autonomy: undefined,
    });
    // The setup's Autonomia goes at creation, with the API's model or a plan.
    expect(newAgentAi({ ...api, autonomy: "never" })).toMatchObject({ model: "claude-opus-5-5", autonomy: "never" });
    const plan = { brain: "claude_code" as const, machineId: "m1", computer: "MacBook", account: null, input };
    expect(newAgentAi({ ...plan, autonomy: "always" })).toMatchObject({ model: "auto", autonomy: "always" });
    expect(newAgentAi(null).autonomy).toBeUndefined();
    expect(screen).toContain("...(thinks.autonomy ? { autonomy: thinks.autonomy } : {})");
  });

  test("Criar agente on the phone: anything Quem pensa offers, as the web's step sends it", async () => {
    expect(pickedAi({ kind: "model", model: "claude-sonnet-5-5" }, [])).toMatchObject({
      model: "claude-sonnet-5-5",
      plan: null,
      connect: null,
    });
    expect(
      pickedAi({ kind: "claude_code", choice: "opencode", machineId: "m1", accountId: "acc-go", model: "glm-5.3" }, []),
    ).toMatchObject({
      model: "auto",
      connect: null,
      plan: { machineId: "m1", input: { brain: "claude_code", account: "acc-go", model: "glm-5.3" } },
    });
    // Automático on a plan is the agent's own already: only the brain is saved. The computer's own ChatGPT sign-in
    // thinks for my agents there: nothing to connect.
    const signedIn = [
      { machineId: "m1", name: "Mac", online: true, mine: true, canAdd: true, keys: true, own: { codex: {} } },
    ] as never;
    const codex = pickedAi({ kind: "codex", choice: "chatgpt", machineId: "m1", model: "auto" }, signedIn);
    expect(codex.plan).toEqual({ machineId: "m1", input: { brain: "codex" } });
    expect(codex.connect).toBeNull();
    // Not signed in there (or not my computer): the plan is saved, then ChatGPT's sign-in opens, as on the web.
    expect(pickedAi({ kind: "codex", choice: "chatgpt", machineId: "m1", model: "auto" }, []).connect).toBe("chatgpt");
    expect(pickedAi({ kind: "claude_code", choice: "claude", machineId: "m1", model: "auto" }, signedIn).connect).toBe(
      "claude",
    );
    // A coding plan with no key yet: made on Automático, Connect opens on that plan once it exists.
    expect(pickedAi({ kind: "connect", choice: "opencode" }, [])).toMatchObject({
      model: "auto",
      plan: null,
      connect: "opencode",
    });
    const screen = await Bun.file(
      new URL("../../src/features/agents/NewAgentScreen.tsx", import.meta.url).pathname,
    ).text();
    expect(screen).toContain("openConnectAi({ agentId: agent.id, plan: thinks.connect })");
    // "Quem pensa" is the one AI choice, for an agent still being made: kept here, applied once it exists.
    expect(screen).toMatch(/<AiChoiceFields\s+target=\{NEW_AGENT\}/);
    expect(screen).toContain("onChange={(next) => editNewAgent({ aiPick: next, optionsBefore: null })}");
    expect(screen).not.toContain('from "./brain-pick"');
    // No last setup: a plan account of mine (one connected before I had an agent) thinks for it, as on the web, else
    // a computer of mine whose Claude Code or Codex is signed in on its own.
    expect(screen).toContain("(proposed || start ? null : (ownPlan ?? null))");
    expect(screen).toContain(
      "const ownPlan = planAccountOption(brainOptions) ?? ownSignInOption(brainOptions, aiAccounts.data?.computers);",
    );
  });

  test("Criar agente's one AI choice: what it shows first, and what a pick sends, as the web's", () => {
    const plan = {
      kind: "claude_code" as const,
      choice: "claude" as const,
      machineId: "m1",
      accountId: "a1",
      model: "auto",
    };
    expect(newAgentChoice(plan, null, true)).toEqual({
      brain: "claude_code",
      machineId: "m1",
      account: "a1",
      model: null,
    });
    const api = { brain: "model" as const, model: "claude-opus-5-5", key: "k1", contextTokens: null };
    expect(newAgentChoice(undefined, api, true)).toEqual({ brain: "model", model: "claude-opus-5-5", key: "k1" });
    expect(newAgentChoice(undefined, null, true)).toEqual({ brain: "model", model: "auto", key: null });
    // Nothing runs it: no choice, only Conectar uma IA.
    expect(newAgentChoice(undefined, null, false)).toBeNull();
    // A key: its model and key at creation; an effort saved right after, on no computer.
    expect(chosenAi({ brain: "model", model: "claude-sonnet-5-5", key: "k2" }, "never")).toEqual({
      model: "claude-sonnet-5-5",
      credentialId: "k2",
      contextTokens: null,
      plan: null,
      autonomy: "never",
      connect: null,
    });
    expect(chosenAi({ brain: "model", model: null, effort: "high" }, undefined)).toMatchObject({
      model: "auto",
      plan: { machineId: null, input: { effort: "high" } },
    });
    // A plan account: Automático at creation, then its computer and its "Quem pensa".
    expect(
      chosenAi({ brain: "codex", account: "a2", machineId: "m2", model: "gpt-5.5", effort: "low" }, undefined),
    ).toMatchObject({
      model: "auto",
      credentialId: null,
      plan: { machineId: "m2", input: { brain: "codex", account: "a2", model: "gpt-5.5", effort: "low" } },
    });
  });
});

test("a Cursor sign-in on the phone: its own steps, or its API key when chosen, never Claude's code", async () => {
  // The flow is a component the tests can't render: what it wires in, as text.
  const flow = await Bun.file(new URL("../../src/features/ai/AddAccount.tsx", import.meta.url).pathname).text();
  expect(flow).toContain('} else if (kind === "cursor") {');
  expect(flow).toContain("agentPage.work.brain.add.cursorFinish");
  expect(flow).toContain("signInKey(planId, kind, cursorKey)");
  expect(signInKey(undefined, "cursor", false)).toEqual({ plan: undefined, provider: undefined });
  expect(signInKey(undefined, "cursor", true)).toEqual({ plan: CURSOR_KEY_PLAN, provider: "cursor" });
  expect(signInKey(undefined, "claude_code", true).plan).toBeUndefined();
  expect(signInKey("zai", "claude_code", false)).toEqual({ plan: planOf("zai") as never, provider: "zai" });
});

describe("Connect an AI's key result (ADR 0160, addendum of 2026-12-13)", () => {
  test("a saved key that thinks says who thinks with it, under the day; one that thinks for nobody yet, saved and no more", async () => {
    const t = await translator("pt-BR");
    const key = (over: Partial<Credential> = {}): Credential => ({
      id: "k1",
      provider: "anthropic",
      label: "Claude",
      keyHint: "0000",
      createdAt: "2026-12-01T00:00:00.000Z",
      revokedAt: null,
      ...over,
    });
    // On the one agent the flow was for: its name in the title, nothing under it.
    expect(keyEnding(t, key(), { kind: "agent", agent: "Lodi" })).toEqual({
      title: "O Lodi já pensa com Claude",
      line: "",
      day: true,
    });
    // Nobody could be moved onto it: kept, and the night stays.
    expect(keyEnding(t, key(), null).day).toBe(false);
    // An endpoint none of whose models passed a test says so.
    const endpoint = key({
      provider: "custom",
      label: "Gateway Sul",
      endpoint: { style: "openai", baseURL: "https://api.example.com/v1", models: [{ id: "m1" }] },
    });
    const untested = keyEnding(t, endpoint, { kind: "all" });
    expect(untested.title).toBe("Chave Gateway Sul salva");
    expect(untested.day).toBe(false);
    expect(untested.line).not.toBe("");
  });
});

describe("the order of use at a limit (ADR 0041 §6)", () => {
  const limited = usage(100);
  const view = (
    over: Partial<
      Pick<AgentBrain, "accounts" | "account" | "accountPinned" | "scope" | "brain" | "ownSignIn" | "ownUsage">
    > = {},
  ) => ({
    brain: "claude_code" as const,
    ownSignIn: false,
    ownUsage: {},
    accounts: [
      account("own", { usage: limited, shared: true, useOrder: 0 }),
      account("next", { usage: usage(20), shared: true, useOrder: 1 }),
    ],
    account: "own" as string | null,
    ...over,
  });
  /** What the screen reads of it: whether it moves on, whether it waits, and with which account meanwhile. */
  const at = (v: ReturnType<typeof view>, owner = "u1") => {
    const chain = agentChain(v, owner);
    return { moves: chain.moves, waits: chain.waits, with: chain.goesOnWith?.id ?? null };
  };

  test("it moves on while another account of its order has room, and waits only when none has or it is pinned", () => {
    expect(at(view())).toEqual({ moves: true, waits: false, with: "next" });
    const full = view({
      accounts: [account("own", { usage: limited, shared: true }), account("next", { usage: limited, shared: true })],
    });
    expect(at(full)).toEqual({ moves: true, waits: true, with: null });
    expect(at(view({ accountPinned: true }))).toEqual({ moves: false, waits: true, with: null });
  });

  test("another maker's account of its order takes its runs at its limit", () => {
    const mixed = view({
      accounts: [
        account("own", { usage: limited, shared: true, useOrder: 0 }),
        account("chatgpt", { kind: "codex", usage: usage(20), shared: true, useOrder: 1 }),
      ],
    });
    expect(at(mixed)).toEqual({ moves: true, waits: false, with: "chatgpt" });
  });

  test("on its computer's own sign-in, the accounts of its order take its runs at its limit too", () => {
    const own = view({ account: null, ownSignIn: true, ownUsage: { claude_code: limited } });
    expect(at(own)).toEqual({ moves: true, waits: false, with: "next" });
    expect(agentChain(own, "u1").next?.map((a) => a.id)).toEqual(["own", "next"]);
    // A computer's own sign-in that can't think for it (someone else connected the computer): nothing to say.
    expect(agentChain(view({ account: null, ownSignIn: false }), "u1").next).toBeNull();
    expect(at(view({ account: null, ownSignIn: true, ownUsage: { claude_code: usage(10) } }))).toEqual({
      moves: true,
      waits: false,
      with: null,
    });
  });

  test("alone on an added account, its computer's own sign-in first is the way out where it thinks for it with room", () => {
    const alone = view({ accounts: [account("own", { usage: usage(30), shared: true })], ownSignIn: true });
    expect(agentChain(alone, "u1").ownFirst).toBe(true);
    // Something follows it already, the sign-in can't think for it, or it is pinned: never offered.
    expect(agentChain(view({ ownSignIn: true }), "u1").ownFirst).toBe(false);
    expect(agentChain({ ...alone, ownSignIn: false }, "u1").ownFirst).toBe(false);
    expect(agentChain({ ...alone, accountPinned: true }, "u1").ownFirst).toBe(false);
    // At its limit, only while the sign-in has room.
    const atLimit = { ...alone, accounts: [account("own", { usage: limited, shared: true })] };
    expect(agentChain({ ...atLimit, ownUsage: { claude_code: usage(10) } }, "u1").ownFirst).toBe(true);
    expect(agentChain({ ...atLimit, ownUsage: { claude_code: limited } }, "u1").ownFirst).toBe(false);
  });

  test("the right hand: its person's own AI goes on with that person's accounts only, the workspace's waits", () => {
    const theirs = view({
      scope: "mine",
      accounts: [
        account("own", { usage: limited, shared: true, mine: true }),
        account("next", { usage: usage(20), shared: true, mine: false, ownerId: "u2" }),
      ],
    });
    expect(at(theirs)).toEqual({ moves: false, waits: true, with: null });
    expect(at(view({ scope: "mine" }))).toEqual({ moves: true, waits: false, with: "next" });
    expect(at(view({ scope: "workspace" }))).toEqual({ moves: false, waits: true, with: null });
  });

  test("Move up and Move down: none up for the first, none down for the last, nothing for who may not move it", () => {
    const order = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(orderMoves(order, { id: "a", canMove: true })).toEqual([{ step: 1, index: 1 }]);
    expect(orderMoves(order, { id: "b", canMove: true })).toEqual([
      { step: -1, index: 0 },
      { step: 1, index: 2 },
    ]);
    expect(orderMoves(order, { id: "c", canMove: true })).toEqual([{ step: -1, index: 1 }]);
    expect(orderMoves(order, { id: "b", canMove: false })).toEqual([]);
  });

  test("an account signed in once per agent is one row in Contas de IA and one place in the order", () => {
    const team = (id: string, over: Partial<MachineAccount> = {}) =>
      ({
        ...account(id, { email: "walter@example.com", sameAs: "t1", ...over }),
        machineId: "m1",
      }) as MachineAccount & {
        machineId: string;
      };
    const rows = ownAccountRows([
      team("t1", { usedBy: ["Ada"], status: "signed_out" }),
      team("t2", { usedBy: ["Theo"] }),
      team("t3", { usedBy: [] }),
      { ...account("p", { email: "pessoal@example.com", sameAs: "p" }), machineId: "m1" },
    ]);
    expect(rows.map((r) => [r.account.id, r.account.usedBy, r.logins.map((l) => l.id)])).toEqual([
      ["t2", ["Ada", "Theo"], ["t1", "t2", "t3"]],
      ["p", [], ["p"]],
    ]);
    // The row reads every login of it: Ada's ended though the row goes by Theo's.
    expect(rows.map((r) => r.signedOut.map((l) => l.id))).toEqual([["t1"], []]);
    const order = [
      { id: "t1", sameAs: "t1" },
      { id: "p", sameAs: "p" },
      { id: "t2", sameAs: "t1" },
    ];
    expect(orderMoves(order, { id: "t2", canMove: true })).toEqual([{ step: 1, index: 1 }]);
    expect(orderMoves(order, { id: "p", canMove: true })).toEqual([{ step: -1, index: 0 }]);
  });

  test("Connect an AI's first page as the web's list: few rows by owner, many the three with most room and the rest a row away", () => {
    const r = (key: string, group: string, used: number | null) => ({
      key,
      group: { key: group, label: group },
      usage: used === null ? null : usage(used),
    });
    const few = haveLayout(
      [r("w", "owner:u2", 10), r("k", "keys", null), r("m", "mine", 50)],
      [
        { key: "owner:u2", text: "Mais 2" },
        { key: "owner:u3", text: "Mais 1" },
      ],
    );
    expect(few.best).toBeNull();
    expect(few.groups.map((g) => [g.key, g.rows.map((x) => x.key), g.note])).toEqual([
      ["mine", ["m"], null],
      ["keys", ["k"], null],
      ["owner:u2", ["w"], "Mais 2"],
      ["owner:u3", [], "Mais 1"],
    ]);
    const many = haveLayout(
      [r("a", "mine", 90), r("b", "mine", 10), r("c", "owner:u2", 40), r("d", "owner:u2", 20)],
      [{ key: "owner:u2", text: "Mais 1" }],
    );
    expect(many.best?.map((x) => x.key)).toEqual(["b", "d", "c"]);
    expect(many.groups.map((g) => g.note)).toEqual(["Mais 1"]);
    // "Todas as contas": every row, by owner, however many.
    const every = haveLayout(
      [r("a", "mine", 90), r("b", "mine", 10), r("c", "owner:u2", 40), r("d", "owner:u2", 20)],
      [],
      true,
    );
    expect(every.best).toBeNull();
    expect(every.groups.flatMap((g) => g.rows.map((x) => x.key))).toEqual(["a", "b", "c", "d"]);
  });

  test("an account a run never moves to has no Move up or Move down, and the others step over it", () => {
    const order = [{ id: "a" }, { id: "solo", movable: false }, { id: "b" }];
    expect(orderMoves(order, { id: "solo", canMove: true })).toEqual([]);
    expect(orderMoves(order, { id: "b", canMove: true })).toEqual([{ step: -1, index: 0 }]);
  });
});

describe("Thinks with: what a tap on an account's row does", () => {
  const row = (login: MachineAccount, over: Partial<Parameters<typeof accountRowAct>[0]> = {}) =>
    accountRowAct({ now: false, usable: true, also: false, login, agentName: "Ada", signs: true, ...over });

  test("the active account, a free login, one that would move, and a shared login", () => {
    expect(row(account("a"), { now: true })).toBe("current");
    expect(row(account("a"))).toBe("use");
    expect(row(account("a", { usedBy: ["Ada"] }))).toBe("use");
    expect(row(account("a", { usedBy: ["Theo"] }))).toBe("move");
    expect(row(account("a", { usedBy: ["Theo"], shared: true }))).toBe("use");
  });

  test("a sign-in first: one more login for this agent, or a signed-out one again, only by who signs in there", () => {
    expect(row(account("a"), { also: true })).toBe("also");
    expect(row(account("a"), { also: true, signs: false })).toBe("locked");
    const out = account("a", { status: "signed_out" });
    expect(row(out, { usable: false, reason: "signed_out" })).toBe("again");
    expect(row(out, { usable: false, reason: "signed_out", signs: false })).toBe("locked");
    // Someone else's signed-out login is theirs to sign in again.
    expect(row(account("a", { status: "signed_out", mine: false }), { usable: false, reason: "signed_out" })).toBe(
      "locked",
    );
    // Another agent's signed-out login thinks for nobody: not listed.
    expect(row(account("a", { status: "signed_out", usedBy: ["Theo"] }), { usable: false, reason: "signed_out" })).toBe(
      null,
    );
  });

  test("one the server says can't think for the agent is listed, dimmed with its reason", () => {
    expect(row(account("a", { mine: false }), { usable: false, reason: "not_allowed" })).toBe("locked");
  });
});

describe("Thinks with: a switch saved there", () => {
  test("a switch offers Undo in the confirmation only when the former choice can be restored", async () => {
    const t = await translator("pt-BR");
    const change = { line: "Ada · Trabalho", said: "Trabalho" };
    let undone = false;
    const undo = () => {
      undone = true;
    };
    const toast = accountToast(t, change, undo);
    expect(toast).toMatchObject({ title: "Salvo", subtitle: change.line });
    expect(toast.action?.label).toBe("Desfazer");
    expect(undone).toBe(false);
    toast.action?.onPress();
    expect(undone).toBe(true);
    expect(accountToast(t, { ...change, undoable: false }, undo)).not.toHaveProperty("action");
    const told = t("connectAi.chat.told", { name: "Nico" });
    expect(accountToast(t, { ...change, told }, undo)).toMatchObject({ title: "Trabalho", subtitle: told });
  });

  test("a switch between keys can restore the assigned key or return to following the default", () => {
    const current = { brain: "model", model: "auto", effort: "high", usesKey: "used" } as const;
    expect(beforeKeyChange(current, true)).toEqual({ brain: "model", model: "auto", effort: "high", key: "used" });
    expect(beforeKeyChange(current, false)).toEqual({ brain: "model", model: "auto", effort: "high", key: null });
    expect(beforeKeyChange({ brain: "model" }, true)).toBeNull();
    expect(beforeKeyChange(current, undefined)).toBeNull();
    expect(beforeKeyChange(null, false)).toBeNull();
    const plan = { brain: "claude_code", account: "work", model: "sonnet", effort: "low" } as const;
    expect(beforeKeyChange(plan, false)).toEqual(plan);
  });

  test("Switch them too only touches agents still on the old plan and records successful moves for Undo", async () => {
    const team = ["Nico", "Ari", "Sol", "Beto"].map((name) => ({ id: name.toLowerCase(), name }));
    const before = { brain: "claude_code", account: "work", model: "sonnet", effort: "low" } as const;
    const tried: string[] = [];
    const moved = await switchOtherAgents(
      team,
      "work",
      async (id) => {
        if (id === "nico") return { ...before, account: "other" };
        if (id === "ari") throw new Error("can't read");
        return before;
      },
      async (id) => {
        tried.push(id);
        if (id === "sol") throw new Error("can't switch");
      },
    );
    expect(tried).toEqual(["sol", "beto"]);
    expect(moved.missed).toEqual(["Nico", "Ari", "Sol"]);
    expect(moved.others).toEqual([{ id: "beto", name: "Beto", before }]);
  });

  const active: AgentAccountOption = {
    key: "team",
    label: "laboratorio.engenharia@example.com",
    sub: "Team · Também usada por Sol e Nico",
    summary: "Team",
    value: "67%",
    act: "current",
    checked: true,
    off: false,
  };

  test("usage and limits sit under the address, with sharing details only inside the picker", () => {
    expect(accountCaption(active, true)).toEqual({ sub: "67% · Team", subLines: 0 });
    expect(accountCaption(active)).toEqual({ sub: "67% · Team · Também usada por Sol e Nico", subLines: 0 });
    expect(accountCaption({ ...active, value: "No limite até 18:00", full: true }, true)).toEqual({
      sub: "No limite até 18:00 · Team",
      subLines: 0,
      subTone: "amber",
    });
    expect(accountCaption({ ...active, value: undefined, sub: "Chave de API" })).toEqual({
      sub: "Chave de API",
      subLines: 0,
    });
  });

  test("the sheet previews one account at a time and only confirms the last choice", () => {
    const saved: string[] = [];
    const option = (key: string, act: AgentAccountOption["act"]): AgentAccountOption => ({
      ...active,
      key,
      checked: false,
      act,
      onPress: () => saved.push(key),
    });
    const plan = option("plan", "use");
    const key = option("api", "use");
    const own = option("computer", "use");
    const move = option("exclusive", "move");
    const rows = [active, plan, key, own, move];
    for (const row of [plan, key, own, move]) {
      const state = accountPickerState(rows, row.key);
      expect(state.active).toBe(active);
      expect(state.selected).toBe(row);
      expect(state.confirm).toBe(row.onPress);
    }
    for (const draft of [null, active.key]) {
      const state = accountPickerState(rows, draft);
      expect(state.selected).toBe(active);
      expect(state.confirm).toBeUndefined();
    }
    expect(saved).toEqual([]);
    accountPickerState(rows, key.key).confirm?.();
    expect(saved).toEqual(["api"]);
  });

  test("a removed or unavailable account cannot be confirmed from a stale draft", () => {
    const draft = { ...active, key: "b", checked: false, act: "use" as const, onPress: () => {} };
    const unavailable: AgentAccountOption[] = [
      { ...draft, off: true },
      { ...draft, act: "locked" },
      { ...draft, act: "again" },
      { ...draft, act: "also" },
      { ...draft, onPress: undefined },
    ];
    for (const rows of [[active], ...unavailable.map((row) => [active, row])]) {
      const state = accountPickerState(rows, draft.key);
      expect(state.selected).toBe(active);
      expect(state.confirm).toBeUndefined();
    }
    expect(accountPickerState([{ ...draft, checked: true }], draft.key).confirm).toBeUndefined();
    expect(accountPickerState([draft], draft.key).confirm).toBe(draft.onPress);
  });

  test("a shared account summarizes a long team, including the selected row, and a move still names everyone", async () => {
    const t = await translator("pt-BR");
    const usedBy = ["Ada", "Sol", "Nico", "Beto", "Ari"];
    const login = account("work", { usedBy, shared: true });
    const pick = { login, usedBy, also: false };
    const sub = agentAccountSub(t, pick, "Ada", "current");
    expect(sub).toContain("Sol");
    expect(sub).toContain("Nico");
    expect(sub).toContain("2");
    expect(sub).not.toContain("Beto");
    expect(agentAccountSub(t, pick, "Ada", "locked", "indisponível")).toBe("indisponível");
    const move = agentAccountSub(t, { ...pick, login: { ...login, shared: false } }, "Ada", "move");
    for (const other of usedBy.slice(1)) expect(move).toContain(other);
  });
});
