import { describe, expect, test } from "bun:test";
import { resources } from "@agenteschat/i18n";
import { matchesWords } from "@agenteschat/ui/search";
import i18next, { type TFunction } from "i18next";
import type { Agent, AgentAudience, AgentBrain, AiComputer, AiStatus, ComputerSetup } from "../src/api/types";
import { setupView } from "../src/lib/computer";
import { latestText, serverBody } from "../src/lib/message-body";
import {
  type AgentAi,
  ALL_AGENTS,
  agentAi,
  agentPlan,
  aiChoiceOf,
  allAgents,
  behindComputer,
  CLOUD_AWAY_MS,
  CLOUD_INSTALL_WAIT_MS,
  catchUp,
  choiceOfIntent,
  connectsPlanFor,
  connectWay,
  defaultTarget,
  dimmedLine,
  firstAgent,
  gateDims,
  gateLine,
  gateRechecks,
  HOST_CONNECT_WAIT_MS,
  hasAiToAdd,
  hostConnecting,
  isStandInLine,
  keptCardState,
  kindOf,
  mayConnectAi,
  type NoAiCard,
  noAiCardOf,
  noAiCardShown,
  noAiLineKey,
  noAiLockedLine,
  noAiReceiptLine,
  noAiStatusKey,
  onlyOwnerReplies,
  othersOffSystem,
  ownSignInElsewhere,
  ownSignInFor,
  PLAN_CHOICES,
  type PlanChoice,
  type PlanGate,
  planGate,
  planGateWithoutAgent,
  planHoldOf,
  planHoldPhoneLine,
  planLineFix,
  planLineKey,
  planMark,
  planOfAccount,
  planOffSystem,
  planOfKind,
  planPickText,
  plansNotYoursOf,
  rightHandUnusable,
  signInAgainPlan,
  signsInOnce,
  signsInPerAgent,
  standInKey,
  withHomeComputer,
} from "../src/lib/no-ai";
import { LOGIN_PER_AGENT, OPENCODE_KEY_PLAN, providerFitsChoice, SHARED_SIGN_INS, signInKey } from "../src/lib/plans";

const enI18n = i18next.createInstance();
void enI18n.init({ lng: "en", resources, initAsync: false });
const enT: TFunction = enI18n.t.bind(enI18n);

const setup = (patch: Partial<ComputerSetup> = {}) =>
  setupView({
    mode: "external",
    state: "preparing",
    step: "installing",
    reason: null,
    since: "2026-10-26T10:00:00.000Z",
    requestedAt: "2026-10-26T10:00:00.000Z",
    expectedReadyAt: null,
    secondsLeft: 240,
    secondsWaited: 60,
    notifyByEmail: true,
    specs: null,
    machineId: null,
    ...patch,
  });

const option = (kind: "claude_code" | "codex", over: Partial<AgentBrain["options"][number]> = {}) => ({
  kind,
  available: true,

  models: [],
  defaultModel: null,
  ...over,
});

/** Ada on the MacBook, hers: every plan can sign in there. */
const brain = (over: Partial<AgentBrain> = {}): AgentBrain => ({
  agentId: "ada",
  speed: "standard",
  brain: "model",
  model: null,
  effectiveModel: null,
  computer: { machineId: "m1", name: "MacBook", online: true },
  options: [option("claude_code"), option("codex")],
  machines: [],
  canEdit: true,
  account: null,
  effort: null,
  accounts: [],
  canManageAccounts: true,
  accountsSupported: true,
  onlyOwner: false,
  canUsePlans: true,
  ownSignIn: false,
  ownUsage: {},
  ...over,
});

const MAC: AiComputer = {
  machineId: "m1",
  name: "MacBook",
  online: true,
  mine: true,
  canAdd: true,
  keys: true,
  brains: { claude_code: true, codex: true },
};

describe("ownSignInElsewhere: one click onto a computer of the owner's whose CLI is signed in", () => {
  const server: AiComputer = { ...MAC, machineId: "host", name: "Server", mine: false };
  const signedIn: AiComputer = { ...MAC, own: { claude_code: { plan: "max" }, codex: {} } };
  const at = (patch: Partial<Parameters<typeof ownSignInElsewhere>[0]> = {}) =>
    ownSignInElsewhere({
      agent: { ownerUserId: "u1" },
      meId: "u1",
      computers: [server, signedIn],
      edition: "selfhost",
      ...patch,
    });

  test("the owner's own signed-in computer, Claude Code first unless the card asked for ChatGPT", () => {
    expect(at()).toEqual({ machineId: "m1", name: "MacBook", kind: "claude_code" });
    expect(at({ kind: "codex" })).toEqual({ machineId: "m1", name: "MacBook", kind: "codex" });
    expect(at({ computers: [server, { ...MAC, own: { codex: {} } }] })?.kind).toBe("codex");
  });

  test("nothing where it couldn't think: offline, not signed in, not the viewer's, another person's agent, the right hand, the Cloud", () => {
    expect(at({ computers: [server, { ...signedIn, online: false }] })).toBeNull();
    expect(at({ computers: [server, MAC] })).toBeNull();
    expect(at({ computers: [{ ...signedIn, mine: false }] })).toBeNull();
    expect(at({ agent: { ownerUserId: "u2" } })).toBeNull();
    // The right hand is the workspace owner's, but the server never moves it to a computer.
    expect(at({ agent: { ownerUserId: "u1", builtin: "right_hand" } })).toBeNull();
    expect(at({ edition: "cloud" })).toBeNull();
    expect(at({ edition: null })).toBeNull();
  });
});

const gate = (patch: Partial<Parameters<typeof planGate>[0]> = {}) =>
  planGate({ choice: "claude", edition: "selfhost", setup: null, brain: brain(), computer: MAC, ...patch });

test("noAiLockedLine: who connects an agent's AI names its owner, or the role that owns it, or the admins", () => {
  expect(noAiLockedLine(enT, { name: "Leo" }, "Ana Souza")).toBe(
    "Who connects Leo's AI: an admin, with an API key, or Ana, with their own plan.",
  );
  expect(noAiLockedLine(enT, { name: "Leo", ownerRoleId: "r1" }, "Support Team")).toBe(
    "Who connects Leo's AI: an admin or whoever holds Support Team.",
  );
  // A role not loaded yet, or no owner: the admins.
  expect(noAiLockedLine(enT, { name: "Leo", ownerRoleId: "r1" }, undefined)).toBe("Only an admin can connect an AI.");
});

describe("planGate: what a plan's panel can do now", () => {
  test("the Cloud's computer on its way (preparing, a capacity wait, a problem) waits in place, before anything loads", () => {
    for (const view of [setup(), setup({ state: "waiting", reason: "capacity" }), setup({ state: "problem" })]) {
      expect(gate({ edition: "cloud", setup: view, brain: undefined })).toEqual({ state: "preparing", view });
    }
  });

  test("the setup says ready but the agent's computer comes with the next refresh: still preparing, with no view", () => {
    const ready = setup({ state: "ready", machineId: "m1" });
    expect(gate({ edition: "cloud", setup: ready, brain: brain({ computer: null }) })).toEqual({
      state: "preparing",
      view: null,
    });
  });

  test("asked again since and still none: nothing is coming, so it's missing on the Cloud too", () => {
    const ready = setup({ state: "ready", machineId: "m1" });
    expect(gate({ edition: "cloud", setup: ready, brain: brain({ computer: null }), caughtUp: true })).toEqual({
      state: "missing",
    });
  });

  test("behindComputer: the Cloud's computer ready and the view has none", () => {
    const ready = setup({ state: "ready", machineId: "m1" });
    const none = brain({ computer: null });
    expect(behindComputer({ edition: "cloud", setup: ready, brain: none })).toBe(true);
    expect(behindComputer({ edition: "cloud", setup: ready, brain: brain() })).toBe(false);
    expect(behindComputer({ edition: "selfhost", setup: ready, brain: none })).toBe(false);
    expect(behindComputer({ edition: "cloud", setup: setup(), brain: none })).toBe(false);
  });

  test("catchUp ends when the reads settle, failed ones too, or at its limit when one never does", async () => {
    let settled = false;
    await catchUp([Promise.resolve(1), Promise.reject(new Error("down"))]).then(() => {
      settled = true;
    });
    expect(settled).toBe(true);
    const started = Date.now();
    await catchUp([new Promise(() => undefined)], 20);
    expect(Date.now() - started).toBeGreaterThanOrEqual(15);
  });

  test("loading until the brain view and the edition are known", () => {
    expect(gate({ brain: undefined })).toEqual({ state: "loading" });
    expect(gate({ edition: null })).toEqual({ state: "loading" });
  });

  test("an agent the viewer doesn't own and can't sign a plan in for, before anything about its computer", () => {
    expect(gate({ brain: brain({ canUsePlans: false, canManageAccounts: false, computer: null }) })).toEqual({
      state: "locked",
      who: "owner",
    });
  });

  test("someone else's agent that the viewer manages: a plan of their own signs in for it where they add accounts", () => {
    expect(gate({ brain: brain({ canUsePlans: false }) })).toEqual({ state: "ready" });
  });

  test("self-host with no computer for the agent: missing", () => {
    expect(gate({ brain: brain({ computer: null }) })).toEqual({ state: "missing" });
  });

  test("its computer is offline", () => {
    expect(gate({ brain: brain({ computer: { machineId: "m1", name: "MacBook", online: false } }) })).toEqual({
      state: "offline",
    });
  });

  test("the plan's program isn't there, the runner is old, or the computer takes no plan key: unsupported", () => {
    const missingCodex = brain({
      options: [option("claude_code"), option("codex", { available: false, reason: "not_installed" })],
    });
    expect(gate({ choice: "chatgpt", brain: missingCodex })).toEqual({ state: "unsupported", reason: "not_installed" });
    // The same computer still takes Claude.
    expect(gate({ brain: missingCodex })).toEqual({ state: "ready" });
    // A server that gives no reason or doesn't know the plan: nothing says it's being installed.
    const unknown = brain({ options: [option("claude_code")] });
    expect(gate({ choice: "chatgpt", brain: unknown })).toEqual({ state: "unsupported", reason: "not_reported" });
    const old = brain({
      options: [option("claude_code", { available: false, reason: "runner_old" }), option("codex")],
    });
    expect(gate({ brain: old })).toEqual({ state: "unsupported", reason: "runner_old" });
    expect(gate({ brain: brain({ accountsSupported: false }) })).toEqual({
      state: "unsupported",
      reason: "runner_old",
    });
    expect(gate({ choice: "zai", computer: { ...MAC, keys: false } })).toEqual({
      state: "unsupported",
      reason: "keys",
    });
    expect(gate({ choice: "zai", computer: undefined })).toEqual({ state: "unsupported", reason: "keys" });
    expect(gate({ choice: "zai" })).toEqual({ state: "ready" });
  });

  test("someone else's connected computer: only they sign a plan in there", () => {
    expect(gate({ brain: brain({ canManageAccounts: false }) })).toEqual({ state: "locked", who: "computer" });
  });

  test("otherwise ready; only missing and unsupported dim a tile", () => {
    expect(gate()).toEqual({ state: "ready" });
    const dims: PlanGate[] = [{ state: "missing" }, { state: "unsupported", reason: "keys" }];
    expect(dims.map(gateDims)).toEqual([true, true]);
    const lit: PlanGate[] = [
      { state: "ready" },
      { state: "loading" },
      { state: "offline" },
      { state: "preparing", view: null },
      { state: "locked", who: "owner" },
    ];
    expect(lit.map(gateDims)).toEqual([false, false, false, false, false]);
  });

  test("the computer's own sign-in, to share: the person connected that computer, and its CLI is signed in there", () => {
    const signedIn: AiComputer = { ...MAC, own: { claude_code: { plan: "max" } } };
    const own = brain({ ownSignIn: true });
    expect(ownSignInFor("claude", own, signedIn)).toBe(true);
    // Claude Code isn't signed in there (or the row isn't in yet): no account to share.
    expect(ownSignInFor("claude", own, MAC)).toBe(false);
    expect(ownSignInFor("claude", own, undefined)).toBe(false);
    // ChatGPT's alike: only once the computer reports Codex's own sign-in (the usage it read with it).
    expect(ownSignInFor("chatgpt", own, signedIn)).toBe(false);
    const codex: AiComputer = { ...MAC, own: { codex: { usage: { windows: [], source: "probe", at: "2026-10-30" } } } };
    expect(ownSignInFor("chatgpt", own, codex)).toBe(true);
    // A coding plan signs in with its key; someone else's computer's sign-in is never the person's, nor is the
    // sign-in of a computer nobody connected (the workspace's), whatever it reports.
    expect(ownSignInFor("zai", own, signedIn)).toBe(false);
    expect(ownSignInFor("claude", brain({ ownSignIn: false }), signedIn)).toBe(false);
    expect(ownSignInFor("chatgpt", brain({ ownSignIn: false }), codex)).toBe(false);
    expect(ownSignInFor("claude", undefined, signedIn)).toBe(false);
  });
});

describe("the Cloud's plan gate tells the truth", () => {
  const NOW = Date.parse("2026-11-05T12:00:00Z");
  const ready = (ago: number) => setup({ state: "ready", step: null, since: new Date(NOW - ago).toISOString() });
  const noCodex = brain({
    computer: { machineId: "m1", name: "Acme", online: true },
    options: [option("claude_code"), option("codex", { available: false, reason: "not_installed" })],
  });
  const codexGate = (ago: number) =>
    planGate({ choice: "chatgpt", edition: "cloud", setup: ready(ago), brain: noCodex, computer: MAC, now: NOW });

  test("a billing hold says so first, for every plan, and offers no sign-in", () => {
    for (const choice of ["claude", "chatgpt", "cursor", "zen", "grok", "gemini", "zai"] as const) {
      const standing = { state: "hold", reason: "payment" } as const;
      expect(gate({ choice, edition: "cloud", standing })).toEqual({ state: "billing", hold: "payment" });
      expect(
        planGateWithoutAgent({ choice, edition: "cloud", setup: null, computers: undefined, standing }).gate,
      ).toEqual({ state: "billing", hold: "payment" });
    }
    expect(gateDims({ state: "billing", hold: "unpaid" })).toBe(true);
    // A review hold isn't about money, and a self-hosted server has no plan to pay.
    expect(gate({ edition: "cloud", standing: { state: "hold", reason: "review" } }).state).not.toBe("billing");
    expect(gate({ standing: { state: "hold", reason: "payment" } }).state).toBe("ready");
    expect(planHoldOf("selfhost", { state: "hold", reason: "payment" })).toBeNull();
    expect(planHoldOf("cloud", { state: "hold", reason: "ended" })).toBe("ended");
    expect(planHoldOf("cloud", { state: "active", reason: null })).toBeNull();
    // Before the edition is known a hold counts: no moment of Connect, and no answer started on a saved key.
    expect(planHoldOf(null, { state: "hold", reason: "payment" })).toBe("payment");
    expect(planHoldOf(null, { state: "active", reason: null })).toBeNull();
  });

  test("the phone's words for a hold: where to pay for whoever pays, who can for anyone else, never a link", () => {
    const t = ((key: string, o?: { a: string; b: string }) => (o ? `${o.a} ${o.b}` : key)) as unknown as TFunction;
    expect(planHoldPhoneLine(t, true)).toBe("connectAi.billing connectAi.billingWeb");
    expect(planHoldPhoneLine(t, false)).toBe("connectAi.billing standing.billing.askAdmin");
  });

  test("a kept message follows the hold first: a key saved earlier reads as ready and changes nothing", () => {
    expect(noAiCardOf({ noAi: { agentId: "a", reason: "plan_hold" } })?.held).toBe(true);
    expect(noAiCardOf({ noAi: { agentId: "a", reason: "no_key" } })?.held).toBeUndefined();
    expect(keptCardState({ hold: "payment", paid: false, ready: true })).toBe("held");
    expect(keptCardState({ hold: "payment", paid: true, ready: false })).toBe("paid");
    expect(keptCardState({ hold: null, paid: true, ready: false })).toBe("connect");
    expect(keptCardState({ hold: null, paid: false, ready: true })).toBe("answer");
  });

  test("on the phone a hold closes keys in words, with the same way out", () => {
    const t = ((key: string, o?: { a: string; b: string }) => (o ? `${o.a} ${o.b}` : key)) as unknown as TFunction;
    expect(planHoldPhoneLine(t, true, "keys")).toBe("connectAi.key.closed connectAi.billingWeb");
  });

  test("on the phone the onboarding's team waits for its plan in words, with the same way out", () => {
    const t = ((key: string, o?: { a: string; b: string }) => (o ? `${o.a} ${o.b}` : key)) as unknown as TFunction;
    expect(planHoldPhoneLine(t, true, "team")).toBe("standing.billing.teamReady connectAi.billingWeb");
    expect(planHoldPhoneLine(t, false, "team")).toBe("standing.billing.teamReady standing.billing.askAdmin");
  });

  test("a dimmed plan's rows always have words: the hold's, the computer's, or that it has none", () => {
    const where = { edition: "cloud", kind: "codex", computer: "Acme" } as const;
    expect(dimmedLine(enT, { state: "billing", hold: "payment" }, where)).toBe(enT("connectAi.billing"));
    expect(dimmedLine(enT, { state: "missing" }, { ...where, edition: "selfhost" })).toBe(
      enT("aiAccounts.connect.noComputer"),
    );
    expect(dimmedLine(enT, { state: "unsupported", reason: "not_installed" }, where)).toBe(
      gateLine(enT, { gate: { state: "unsupported", reason: "not_installed" }, ...where })?.text ?? "",
    );
  });

  test("a CLI at a version agentes.chat holds back: needs an update there, with its command where it has one", () => {
    const where = { edition: "selfhost", computer: "Acme" } as const;
    const gate = { state: "unsupported", reason: "cli_outdated" } as const;
    expect(gateLine(enT, { gate, kind: "claude_code", ...where })?.text).toBe(
      "Claude Code on Acme needs an update before agents can use it. Run claude update there.",
    );
    expect(gateLine(enT, { gate, kind: "codex", ...where })?.text).toBe(
      "Codex on Acme needs an update before agents can use it.",
    );
  });

  test("a CLI missing from a computer ready just now may still be coming; past that it never reads as installing", () => {
    const soon = codexGate(CLOUD_INSTALL_WAIT_MS - 60_000);
    expect(soon).toEqual({ state: "unsupported", reason: "not_installed" });
    expect(gateRechecks(soon, "cloud")).toBe(true);
    const late = codexGate(CLOUD_INSTALL_WAIT_MS + 60_000);
    expect(late).toEqual({ state: "unsupported", reason: "not_installed", overdue: true });
    expect(gateRechecks(late, "cloud")).toBe(false);
    const line = cloudLine(late);
    // Missing there is ours to install: said as such, never as the person's plan or as something on its way.
    expect(line?.text).toContain("isn't installed on Acme");
    expect(line?.text).toContain("on our side");
    expect(line?.text).not.toContain("being installed");
    expect(line?.rechecks).toBe(false);
    expect(cloudLine({ state: "unsupported", reason: "cant_start", overdue: true })?.text).toContain(
      "won't change by itself",
    );
  });

  test("every plan's program gets the same honest line", () => {
    for (const kind of ["claude_code", "codex", "cursor", "opencode", "grok", "antigravity", "devin"] as const) {
      const line = cloudLine({ state: "unsupported", reason: "not_installed", overdue: true }, kind);
      expect(line?.text).toContain("Acme");
      expect(line?.text).toContain("API key");
    }
  });

  test("a computer away past a restart stops promising it comes back by itself", () => {
    const seen = (ago: number) =>
      ({ os: "linux", mode: "system", lastSeenAt: new Date(NOW - ago).toISOString() }) as const;
    const line = (ago: number) => cloudLine({ state: "offline" }, "codex", seen(ago))?.text;
    expect(line(60_000)).toContain("reconnecting");
    expect(line(CLOUD_AWAY_MS + 60_000)).toContain("away longer");
  });

  test("a computer away moving to another server says so, never to use an API key for now", () => {
    const maintenance = { kind: "moving", since: "", eta: null, detail: null, away: true };
    const moving = { lastSeenAt: new Date(NOW - CLOUD_AWAY_MS - 60_000).toISOString(), moving: true, maintenance };
    const line = cloudLine({ state: "offline" }, "claude_code", moving);
    expect(line?.text).toBe("Acme: Moving to a new server… back in a few minutes");
  });

  function cloudLine(
    g: Parameters<typeof gateLine>[1]["gate"],
    kind: Parameters<typeof gateLine>[1]["kind"] = "codex",
    machine?: Parameters<typeof gateLine>[1]["machine"],
  ) {
    return gateLine(enT, { gate: g, edition: "cloud", kind, computer: "Acme", machine, now: NOW });
  }
});

describe("planGateWithoutAgent: a plan connected before its owner has any agent", () => {
  const SERVER: AiComputer = { ...MAC, machineId: "m2", name: "Servidor", mine: false };
  const at = (patch: Partial<Parameters<typeof planGateWithoutAgent>[0]> = {}) =>
    planGateWithoutAgent({ choice: "claude", edition: "selfhost", setup: null, computers: [MAC], ...patch });

  test("ready on a computer they may add accounts to, with no agent at all", () => {
    expect(at()).toEqual({ gate: { state: "ready" }, computer: MAC });
    // The first one that runs the plan, online, among those they may add to.
    const off = { ...MAC, online: false };
    const noCodex = { ...SERVER, brains: { claude_code: true, codex: false } };
    expect(at({ choice: "chatgpt", computers: [off, noCodex, SERVER] }).computer).toBe(SERVER);
    expect(at({ computers: [{ ...MAC, canAdd: false }, SERVER] }).computer).toBe(SERVER);
  });

  test("one more account for an agent signs in on that agent's computer only, never another one that fits", () => {
    expect(at({ computers: [MAC, SERVER], machineId: SERVER.machineId }).computer).toBe(SERVER);
    // That computer can't take it now: said for it, not signed in elsewhere.
    const away = { ...SERVER, online: false };
    expect(at({ computers: [MAC, away], machineId: SERVER.machineId })).toEqual({
      gate: { state: "offline" },
      computer: away,
    });
    const locked = { ...SERVER, canAdd: false };
    const theirs = { id: "m2", pairedBy: { id: "u-ana", name: "Ana" }, execAllowed: true };
    expect(at({ computers: [MAC, locked], machines: [theirs], machineId: SERVER.machineId })).toEqual({
      gate: { state: "locked", who: "computer" },
      computer: locked,
    });
  });

  test("the Cloud's computer on its way waits in place; loading until the computers and the edition are known", () => {
    const view = setup();
    expect(at({ edition: "cloud", setup: view, computers: undefined })).toEqual({ gate: { state: "preparing", view } });
    expect(at({ edition: "cloud", computers: [] })).toEqual({ gate: { state: "preparing", view: null } });
    expect(at({ computers: undefined }).gate).toEqual({ state: "loading" });
    expect(at({ edition: null }).gate).toEqual({ state: "loading" });
  });

  test("never a dead end: no computer offers connecting one, and the reasons are the panel's own", () => {
    expect(at({ computers: [] }).gate).toEqual({ state: "missing" });
    expect(at({ computers: [{ ...MAC, online: false }] }).gate).toEqual({ state: "offline" });
    expect(
      at({
        choice: "chatgpt",
        computers: [{ ...MAC, brains: { claude_code: true, codex: false }, off: { codex: "not_installed" } }],
      }).gate,
    ).toEqual({ state: "unsupported", reason: "not_installed" });
    expect(at({ choice: "zai", computers: [{ ...MAC, keys: false }] }).gate).toEqual({
      state: "unsupported",
      reason: "keys",
    });
    // Someone else's computer: only they sign a plan in there. Theirs on a runner without accounts: too old.
    const theirs = { id: "m2", pairedBy: { id: "u-ana", name: "Ana" }, execAllowed: true };
    expect(at({ computers: [{ ...SERVER, canAdd: false }], machines: [theirs] }).gate).toEqual({
      state: "locked",
      who: "computer",
    });
    expect(at({ computers: [{ ...MAC, canAdd: false }] }).gate).toEqual({ state: "unsupported", reason: "runner_old" });
    // One nobody connected (the server's own) is anyone's to add to: not adding there is its runner, never a lock.
    const old = at({ computers: [{ ...SERVER, canAdd: false }], machines: [{ ...theirs, pairedBy: null }] });
    expect(old).toEqual({
      gate: { state: "unsupported", reason: "runner_old" },
      computer: { ...SERVER, canAdd: false },
    });
  });

  test("a program that can't run says the server's reason, never a guess that it's on its way", () => {
    const noClaude = { ...MAC, brains: { claude_code: false, codex: true } };
    const reasons = ["tool_off", "exec_off", "runner_old", "not_installed", "not_reported"] as const;
    for (const reason of reasons)
      expect(at({ computers: [{ ...noClaude, off: { claude_code: reason } }] }).gate).toEqual({
        state: "unsupported",
        reason,
      });
    // An older server gives no reason: nothing says it's being installed.
    expect(at({ computers: [noClaude] }).gate).toEqual({ state: "unsupported", reason: "not_reported" });
  });

  test("a computer that never connected is offline, not a runner to update", () => {
    const paired = { ...MAC, online: false, canAdd: false };
    expect(at({ computers: [paired] })).toEqual({ gate: { state: "offline" }, computer: paired });
  });
});

describe("hostConnecting: the server's own computer added with a new workspace", () => {
  const NOW = Date.parse("2026-11-26T12:00:00Z");
  const offline: PlanGate = { state: "offline" };
  const host = { kind: "host" as const, lastSeenAt: null, createdAt: new Date(NOW - 10_000).toISOString() };

  test("offline before its runner's first sync: connecting, not a computer to wait for or replace with a key", () => {
    expect(hostConnecting(offline, host, NOW)).toBe(true);
  });

  test("only the server's own, never seen, and only while the runner's sync may still come", () => {
    expect(hostConnecting({ state: "ready" }, host, NOW)).toBe(false);
    expect(hostConnecting(offline, { ...host, kind: "connected" }, NOW)).toBe(false);
    expect(hostConnecting(offline, { ...host, lastSeenAt: new Date(NOW - 60_000).toISOString() }, NOW)).toBe(false);
    const old = { ...host, createdAt: new Date(NOW - HOST_CONNECT_WAIT_MS).toISOString() };
    expect(hostConnecting(offline, old, NOW)).toBe(false);
    expect(hostConnecting(offline, undefined, NOW)).toBe(false);
  });

  test("a last seen kept from who may not read it isn't one that never connected", () => {
    expect(hostConnecting(offline, { ...host, protocol: 1 }, NOW)).toBe(true);
    expect(hostConnecting(offline, { ...host, protocol: 126 }, NOW)).toBe(false);
  });
});

describe("withHomeComputer: a self-hosted agent with no computer signs its plan in on one the person may give it", () => {
  const NOW = Date.parse("2026-12-20T12:00:00Z");
  const KINDS = ["claude_code", "codex", "antigravity", "opencode"] as const;
  const options = KINDS.map((kind) => ({ ...option("claude_code"), kind }));
  const SERVER = { machineId: "m2", name: "", online: true, os: "linux", options };
  const box: AiComputer = {
    ...MAC,
    machineId: "m2",
    name: "",
    brains: { claude_code: true, codex: true, antigravity: true, opencode: true },
  } as AiComputer;
  // What the server says of an agent with no computer: no options, no accounts to add.
  const none = brain({ computer: null, options: [], canManageAccounts: false, accountsSupported: false });
  const host = { id: "m2", kind: "host" as const, lastSeenAt: null, createdAt: new Date(NOW - 10_000).toISOString() };
  const gateOf = (choice: PlanChoice, view: AgentBrain | undefined, computer?: AiComputer) =>
    planGate({ choice, edition: "selfhost", setup: null, brain: view, computer });

  test("Claude, ChatGPT, Gemini and OpenCode sign in on the computer it may have, instead of only an API key", () => {
    for (const choice of ["claude", "chatgpt", "gemini", "zen"] as const)
      expect(gateOf(choice, none)).toEqual({ state: "missing" });
    const view = withHomeComputer({ ...none, machines: [SERVER] }, [box], [], "selfhost", NOW);
    expect(view?.computer).toEqual({ machineId: "m2", name: "", online: true, os: "linux" });
    for (const choice of ["claude", "chatgpt", "gemini", "zen"] as const) {
      const g = gateOf(choice, view, box);
      expect(g).toEqual({ state: "ready" });
      expect(gateDims(g)).toBe(false);
    }
  });

  test("the server's own computer waiting for its token reads as connecting, its steps in view", () => {
    const joining = { ...SERVER, online: false };
    const view = withHomeComputer({ ...none, machines: [joining] }, [], [host], "selfhost", NOW);
    for (const choice of ["claude", "chatgpt", "gemini", "zen"] as const) {
      const g = gateOf(choice, view);
      expect(g).toEqual({ state: "offline" });
      expect(hostConnecting(g, host, NOW)).toBe(true);
    }
    // Past the wait it is a computer like any other: nothing to lend, so the plan still needs one.
    const late = NOW + HOST_CONNECT_WAIT_MS;
    expect(withHomeComputer({ ...none, machines: [joining] }, [], [host], "selfhost", late)?.computer).toBeNull();
  });

  test("an online computer comes first; one the person may not add accounts to or give it is never lent", () => {
    const off = { ...SERVER, machineId: "m3", online: false };
    const offRow = { ...box, machineId: "m3", online: false };
    expect(
      withHomeComputer({ ...none, machines: [off, SERVER] }, [offRow, box], [], "selfhost", NOW)?.computer,
    ).toMatchObject({ machineId: "m2" });
    const offered = { ...none, machines: [SERVER] };
    expect(withHomeComputer(offered, [{ ...box, canAdd: false }], [], "selfhost", NOW)).toBe(offered);
    expect(withHomeComputer(none, [box], [], "selfhost", NOW)).toBe(none);
  });

  test("an agent with a computer, and the Cloud's, are read as they are", () => {
    const own = brain();
    expect(withHomeComputer(own, [box], [], "selfhost", NOW)).toBe(own);
    const cloud = { ...none, machines: [SERVER] };
    expect(withHomeComputer(cloud, [box], [], "cloud", NOW)).toBe(cloud);
    expect(withHomeComputer(undefined, [box], [], "selfhost", NOW)).toBeUndefined();
  });
});

describe("choiceOfIntent and agentPlan: the AI a dialog opens on", () => {
  test("what a message asked for, and nothing for any or a task", () => {
    expect((["claude", "chatgpt", "api_key", "any", "task", undefined] as const).map(choiceOfIntent)).toEqual([
      "claude",
      "chatgpt",
      "key",
      null,
      null,
      null,
    ]);
  });

  test("an agent on a plan brain, its own plan; on the workspace's model, none", () => {
    const on = (kind: "claude_code" | "codex" | "model", provider?: string): Pick<Agent, "brain"> => ({
      brain: { kind, model: null, ...(provider ? { provider } : {}) },
    });
    expect([on("codex"), on("claude_code"), on("claude_code", "kimi"), on("model"), undefined].map(agentPlan)).toEqual([
      "chatgpt",
      "claude",
      "kimi",
      null,
      null,
    ]);
  });
});

describe("the agent a plan starts on, and the order of the plans", () => {
  const agents = [{ id: "ada" }, { id: "theo" }, { id: "lia" }];
  test("the one asked for, then the first with no AI, then the first", () => {
    expect(firstAgent(agents, () => true, "lia")?.id).toBe("lia");
    expect(firstAgent(agents, (id) => id === "ada")?.id).toBe("theo");
    expect(firstAgent(agents, () => true)?.id).toBe("ada");
    expect(firstAgent(agents, () => false, "someone-else")?.id).toBe("ada");
    expect(firstAgent([], () => false)).toBeUndefined();
  });

  test("Claude, ChatGPT, Gemini, Grok, Cursor, Devin, OpenCode, then the coding plans; ChatGPT signs in through Codex, the others through their own CLIs", () => {
    expect(PLAN_CHOICES).toEqual([
      "claude",
      "chatgpt",
      "gemini",
      "grok",
      "cursor",
      "devin",
      "zen",
      "zai",
      "kimi",
      "minimax",
      "opencode",
    ]);
    expect(PLAN_CHOICES.map((c: PlanChoice) => kindOf(c))).toEqual([
      "claude_code",
      "codex",
      "antigravity",
      "grok",
      "cursor",
      "devin",
      "opencode",
      "claude_code",
      "claude_code",
      "claude_code",
      "claude_code",
    ]);
  });

  test("a search finds a plan by the CLI it thinks through, in any case", () => {
    const found = (q: string) => PLAN_CHOICES.filter((c) => matchesWords(planPickText(enT, c), q));
    expect(found("codex")).toEqual(["chatgpt"]);
    expect(found("CODEX")).toEqual(["chatgpt"]);
    expect(found("claude code")).toEqual(["claude"]);
    expect(found("Gemini CLI")).toEqual(["gemini"]);
    expect(found("antigravity")).toEqual(["gemini"]);
    expect(found("grok build")).toEqual(["grok"]);
  });
});

describe("All agents: one login per agent, the key pasted once", () => {
  test("every plan signs in once per agent, ChatGPT's and Cursor's too", () => {
    expect(LOGIN_PER_AGENT).toEqual({ claude_code: true, codex: true, cursor: true, key: true });
    expect(PLAN_CHOICES.filter(signsInPerAgent)).toEqual([...PLAN_CHOICES]);
  });

  /** Ada and Theo have no AI, Lia is on GLM Coding, Bo on the API key, Cy on Claude, Di on the other computer. */
  const team = ["ada", "theo", "lia", "bo", "cy", "di"].map((id) => ({ id }));
  const ai: Record<string, AgentAi> = { ada: null, theo: null, lia: "zai", bo: "key", cy: "claude", di: null };
  const machines: Record<string, string> = { di: "m2" };
  const set = (choice: PlanChoice, agents = team, aiOf = (id: string) => ai[id] ?? null) =>
    allAgents({ choice, agents, aiOf, machineOf: (id) => machines[id] ?? "m1" }).map((a) => a.id);

  test("the agents with no AI on the first one's computer and those on this plan; never one on the key or another plan", () => {
    expect(set("zai")).toEqual(["ada", "theo", "lia"]);
    expect(set("kimi")).toEqual(["ada", "theo"]);
    // The first one's computer decides: with Di first, Di's, where nobody else fits.
    expect(set("zai", [...team.filter((a) => a.id === "di"), ...team.filter((a) => a.id !== "di")])).toEqual([]);
    // No computer yet (the Cloud's on its way) is one place for all of them.
    expect(
      allAgents({ choice: "zai", agents: team, aiOf: () => null, machineOf: () => null }).map((a) => a.id),
    ).toEqual(["ada", "theo", "lia", "bo", "cy", "di"]);
  });

  test("Claude's and ChatGPT's like a coding plan's, and none for a single agent", () => {
    expect(set("claude")).toEqual(["ada", "theo", "cy"]);
    expect(set("chatgpt")).toEqual(["ada", "theo"]);
    expect(set("zai", [{ id: "ada" }, { id: "bo" }])).toEqual([]);
  });

  test("one sign-in for all of them where the computer says so: ChatGPT's, Gemini's, Grok's and OpenCode's too", () => {
    // Where each agent is its own OS user, Claude's, ChatGPT's, Gemini's and Grok's sign-ins and plans' and OpenCode's
    // keys think for all of them.
    expect(SHARED_SIGN_INS).toEqual({
      claude_code: true,
      codex: true,
      antigravity: true,
      grok: true,
      opencode: true,
      key: true,
    });
    const sharing = { shares: { claude_code: true, codex: true, key: true } };
    expect(signsInOnce("chatgpt", sharing)).toBe(true);
    expect(signsInOnce("gemini", sharing)).toBe(false);
    expect(signsInOnce("grok", sharing)).toBe(false);
    expect(signsInOnce("grok", { shares: { ...sharing.shares, grok: true } })).toBe(true);
    expect(signsInOnce("zen", sharing)).toBe(false);
    expect(signsInOnce("zen", { shares: { ...sharing.shares, opencode: true } })).toBe(true);
    expect(signsInOnce("gemini", { shares: { ...sharing.shares, antigravity: true } })).toBe(true);
    expect(signsInOnce("zai", { shares: { claude_code: true, codex: false, key: false } })).toBe(false);
    expect(signsInOnce("claude", undefined)).toBe(false);
    const sharedOn = (id: string | null) => id === "m1";
    const once = (choice: PlanChoice) =>
      allAgents({
        choice,
        agents: team,
        aiOf: (id) => ai[id] ?? null,
        machineOf: (id) => machines[id] ?? "m1",
        sharedOn,
      }).map((a) => a.id);
    expect(once("chatgpt")).toEqual(["ada", "theo"]);
    // Elsewhere ChatGPT's signs in once per agent, as Claude's.
    expect(
      allAgents({ choice: "chatgpt", agents: team, aiOf: (id) => ai[id] ?? null, machineOf: () => "m2", sharedOn }).map(
        (a) => a.id,
      ),
    ).toEqual(["ada", "theo", "di"]);
  });

  test("the panel opens on the agent asked for, then all of them while two have no AI, then the first with no AI", () => {
    const agents = team;
    const all = allAgents({
      choice: "zai",
      agents,
      aiOf: (id) => ai[id] ?? null,
      machineOf: (id) => machines[id] ?? "m1",
    });
    const hasAi = (id: string) => ai[id] !== null;
    expect(defaultTarget({ agents, set: all, hasAi, asked: "theo" })).toBe("theo");
    expect(defaultTarget({ agents, set: all, hasAi })).toBe(ALL_AGENTS);
    expect(defaultTarget({ agents, set: all, hasAi, asked: "someone-else" })).toBe(ALL_AGENTS);
    // One left with no AI, or no set at all (Claude): the first with no AI.
    expect(defaultTarget({ agents, set: all, hasAi: (id) => id !== "theo" })).toBe("theo");
    expect(defaultTarget({ agents, set: [], hasAi })).toBe("ada");
    expect(defaultTarget({ agents: [], set: [], hasAi })).toBeUndefined();
  });

  test("the agent whose face asks comes before the first with no AI, while it has none; All agents still comes first", () => {
    const hasAi = (id: string) => ai[id] !== null;
    const zai = allAgents({ choice: "zai", agents: team, aiOf: (id) => ai[id] ?? null, machineOf: () => "m1" });
    expect(defaultTarget({ agents: team, set: [], hasAi, host: "theo" })).toBe("theo");
    expect(defaultTarget({ agents: team, set: [], hasAi, host: "di" })).toBe("di");
    // Once it has an AI, the next plan goes to the first with none.
    expect(defaultTarget({ agents: team, set: [], hasAi, host: "lia" })).toBe("ada");
    expect(defaultTarget({ agents: team, set: zai, hasAi, host: "theo" })).toBe(ALL_AGENTS);
    expect(defaultTarget({ agents: team, set: [], hasAi, host: "theo", picked: ALL_AGENTS })).toBe("theo");
    expect(defaultTarget({ agents: team, set: [], hasAi, host: "theo", picked: "ada" })).toBe("ada");
  });

  test("a pick holds while the plan allows it: All agents elsewhere is the first with no AI", () => {
    const hasAi = (id: string) => ai[id] !== null;
    const zai = allAgents({ choice: "zai", agents: team, aiOf: (id) => ai[id] ?? null, machineOf: () => "m1" });
    expect(defaultTarget({ agents: team, set: zai, hasAi, asked: "theo", picked: ALL_AGENTS })).toBe(ALL_AGENTS);
    expect(defaultTarget({ agents: team, set: [], hasAi, asked: "theo", picked: ALL_AGENTS })).toBe("ada");
    expect(defaultTarget({ agents: team, set: zai, hasAi, asked: "theo", picked: "lia" })).toBe("lia");
    // With no set, whose computer the panel reads: the first with no AI, where All agents is too.
    expect(defaultTarget({ agents: team, set: [], hasAi, picked: ALL_AGENTS })).toBe("ada");
    expect(zai[0]?.id).toBe("ada");
  });

  test("the set is on the first with no AI's computer, even after one on this plan", () => {
    const agents = [{ id: "lia" }, { id: "ada" }, { id: "theo" }];
    const aiOf = (id: string): AgentAi => (id === "lia" ? "zai" : null);
    const machineOf = (id: string) => (id === "lia" ? "m2" : "m1");
    expect(allAgents({ choice: "zai", agents, aiOf, machineOf }).map((a) => a.id)).toEqual(["ada", "theo"]);
  });

  test("what an agent thinks with, from its row and its AI status", () => {
    expect(agentAi({ brain: { kind: "codex", model: null } }, "ready")).toBe("chatgpt");
    expect(agentAi({ brain: { kind: "claude_code", model: null } }, "no_ai")).toBe("claude");
    expect(agentAi({ brain: { kind: "claude_code", model: null, provider: "zai" } }, "ready")).toBe("zai");
    expect(agentAi({ brain: { kind: "model", model: null } }, "ready")).toBe("key");
    expect(agentAi({ brain: { kind: "grok", model: null } }, "ready")).toBe("grok");
    expect([planOfKind("grok"), planMark("grok")]).toEqual(["grok", "grok"]);
    expect(agentAi({ brain: { kind: "antigravity", model: null } }, "ready")).toBe("gemini");
    expect([planOfKind("antigravity"), planMark("gemini"), kindOf("gemini")]).toEqual([
      "gemini",
      "gemini",
      "antigravity",
    ]);
    // A Gemini Enterprise seat is an account of the Gemini plan, as a personal Google one; a coding plan, its key's.
    expect(providerFitsChoice("enterprise", "gemini", false)).toBe(true);
    expect(providerFitsChoice(null, "gemini", false)).toBe(true);
    expect(providerFitsChoice("zai", "claude", false)).toBe(false);
    expect(providerFitsChoice("zai", "zai", true)).toBe(true);
    expect(agentAi({ brain: { kind: "model", model: null } }, "no_ai")).toBeNull();
    expect(agentAi(undefined, undefined)).toBeNull();
  });

  test("what its Quem pensa says pays: the API key, or the plan of the account it thinks with", () => {
    const opencode = { id: "a_oc", kind: "claude_code", provider: "opencode" } as AgentBrain["accounts"][number];
    expect(aiChoiceOf({ brain: "model", account: null, accounts: [] })).toBe("key");
    expect(aiChoiceOf({ brain: "codex", account: null, accounts: [] })).toBe("chatgpt");
    expect(aiChoiceOf({ brain: "claude_code", account: "a_oc", accounts: [opencode] })).toBe("opencode");
    // The computer's own sign-in is Claude's, whatever keys are there.
    expect(aiChoiceOf({ brain: "claude_code", account: null, accounts: [opencode] })).toBe("claude");
  });
});

describe("the note before inviting: no agent would answer anyone else", () => {
  const ME = "u_ana";
  const ONLY_ME: AgentAudience = { mode: "owner", userIds: [] };
  const agent = (id: string, audience: AgentAudience, ownerUserId: string | null = ME): Agent => ({
    id,
    name: id,
    handle: id,
    role: "",
    instructions: "",
    model: "auto",
    ownerUserId,
    hasCredential: false,
    createdAt: "2026-10-27T10:00:00.000Z",
    audience,
  });
  const everyone: AgentAudience = { mode: "everyone", userIds: [] };

  test("every agent with an AI is mine and answers only me", () => {
    const team = [agent("ada", ONLY_ME), agent("theo", ONLY_ME), agent("lia", everyone)];
    // Lia has no AI yet: she answers nobody, whatever her audience says.
    expect(onlyOwnerReplies(team, (id) => id !== "lia", ME)).toBe(true);
  });

  test("not while one on the API key answers everyone, one answers some people, or someone else's agent thinks", () => {
    const hasAi = () => true;
    expect(onlyOwnerReplies([agent("ada", ONLY_ME), agent("bo", everyone)], hasAi, ME)).toBe(false);
    expect(
      onlyOwnerReplies([agent("ada", ONLY_ME), agent("bo", { mode: "people", userIds: ["u_bia"] })], hasAi, ME),
    ).toBe(false);
    expect(onlyOwnerReplies([agent("ada", ONLY_ME), agent("bo", ONLY_ME, "u_bia")], hasAi, ME)).toBe(false);
  });

  test("not while no agent has an AI", () => {
    expect(onlyOwnerReplies([agent("ada", ONLY_ME)], () => false, ME)).toBe(false);
    expect(onlyOwnerReplies([], () => true, ME)).toBe(false);
  });
});

describe("a card whose plan's sign-in ended", () => {
  const meta = (reason: string) => ({
    bodyCode: "no_ai",
    noAi: { agentId: "ada", forUserId: null, reason, intent: "task", runId: "r1" },
  });

  test("the agent says its AI is signed out, not that it has none", () => {
    expect(noAiCardOf(meta("not_signed_in"))?.signedOut).toBe(true);
    expect(noAiCardOf(meta("no_key"))?.signedOut).toBeUndefined();
    const t = ((key: string) => key) as unknown as TFunction;
    expect(serverBody(t, "…", meta("not_signed_in"))).toBe("chat.body.no_ai_signed_out");
    expect(serverBody(t, "…", meta("no_key"))).toBe("chat.body.no_ai");
  });

  test("Sign in again opens on the agent's own plan; with no plan left to sign in to, Connect at the card's step", () => {
    const out = { signedOut: true };
    const on = (kind: "claude_code" | "codex" | "model", provider?: string): Pick<Agent, "brain"> => ({
      brain: { kind, model: null, ...(provider ? { provider } : {}) },
    });
    expect(signInAgainPlan(out, on("claude_code"))).toBe("claude");
    expect(signInAgainPlan(out, on("codex"))).toBe("chatgpt");
    expect(signInAgainPlan(out, on("claude_code", "zai"))).toBe("zai");
    expect(signInAgainPlan(out, on("model"))).toBeNull();
    expect(signInAgainPlan(out, undefined)).toBeNull();
    expect(signInAgainPlan({}, on("codex"))).toBeNull();
  });

  test("the computer's own sign-in isn't there: its own card, Connect on that CLI's plan, never Sign in again", () => {
    const own = (cli: string) => ({ ...meta("not_signed_in"), noAi: { ...meta("not_signed_in").noAi, own: cli } });
    const card = noAiCardOf(own("codex"));
    expect(card?.own).toBe("codex");
    expect(card?.signedOut).toBeUndefined();
    expect(signInAgainPlan(card ?? {}, { brain: { kind: "codex", model: null } })).toBeNull();
    expect(noAiCardOf(own("claude_code"))?.own).toBe("claude_code");
    expect([planOfKind("codex"), planOfKind("claude_code")]).toEqual(["chatgpt", "claude"]);
    // Only with `not_signed_in`, and only a CLI it knows: anything else stays the card it was.
    expect(noAiCardOf(own("gemini"))).toMatchObject({ signedOut: true });
    expect(noAiCardOf({ ...meta("no_key"), noAi: { ...meta("no_key").noAi, own: "codex" } })?.own).toBeUndefined();
    // Its line, above the card and in the lists' previews (`previewMeta` keeps `own`): that CLI isn't signed in
    // there, never that a sign-in ended.
    const t = ((key: string, o?: { brain?: string }) => `${key}:${o?.brain ?? ""}`) as unknown as TFunction;
    expect(serverBody(t, "…", own("codex"))).toBe("chat.body.no_ai_not_signed_in:Codex");
    expect(serverBody(t, "…", { bodyCode: "no_ai", noAi: { reason: "not_signed_in", own: "claude_code" } })).toBe(
      "chat.body.no_ai_not_signed_in:Claude Code",
    );
    expect(serverBody(t, "…", own("gemini"))).toBe("chat.body.no_ai_signed_out:");
  });
});

describe("Cursor (ADR 0114): a plan of its own, signed in through its CLI", () => {
  test("its accounts and agents read as Cursor's plan, signed in once per agent, and a signed-out CLI names Cursor", () => {
    expect(planOfKind("cursor")).toBe("cursor");
    expect(planOfAccount({ kind: "cursor", provider: null })).toBe("cursor");
    // An account made with a Cursor API key is still Cursor's plan.
    expect(planOfAccount({ kind: "cursor", provider: "cursor" })).toBe("cursor");
    expect(agentAi({ brain: { kind: "cursor", model: null } }, "ready")).toBe("cursor");
    expect(signsInPerAgent("cursor")).toBe(true);
    const t = ((key: string, o?: { brain?: string }) => `${key}:${o?.brain ?? ""}`) as unknown as TFunction;
    expect(serverBody(t, "…", { bodyCode: "no_ai", noAi: { reason: "not_signed_in", own: "cursor" } })).toBe(
      "chat.body.no_ai_not_signed_in:Cursor",
    );
  });
});

describe("OpenCode (ADR 0132): its free tier or its key, through its own CLI", () => {
  test("its accounts and agents read as OpenCode, its mark is OpenCode's, a key thinks for several agents", () => {
    expect(planOfKind("opencode")).toBe("zen");
    expect(planOfAccount({ kind: "opencode", provider: "zen" })).toBe("zen");
    // OpenCode Go's key on Claude Code stays the coding plan.
    expect(planOfAccount({ kind: "claude_code", provider: "opencode" })).toBe("opencode");
    expect(agentAi({ brain: { kind: "opencode", model: null } }, "ready")).toBe("zen");
    expect(planMark("zen")).toBe("opencode");
    expect(signsInPerAgent("zen")).toBe(true);
    expect(signInKey(undefined, "opencode", false)).toEqual({ plan: OPENCODE_KEY_PLAN, provider: "zen" });
    const t = ((key: string, o?: { brain?: string }) => `${key}:${o?.brain ?? ""}`) as unknown as TFunction;
    expect(serverBody(t, "…", { bodyCode: "no_ai", noAi: { reason: "not_signed_in", own: "opencode" } })).toBe(
      "chat.body.no_ai_not_signed_in:OpenCode",
    );
  });
});

describe("why a plan can't sign in yet, in plain words (`gateLine`)", () => {
  const instance = i18next.createInstance();
  void instance.init({ lng: "pt-BR", fallbackLng: "en", resources, initAsync: false });
  const pt = instance.t.bind(instance) as TFunction;
  const computer = "Computador da Acme";
  const line = (gate: PlanGate, edition: "cloud" | "selfhost", kind: "claude_code" | "codex" = "codex") =>
    gateLine(pt, { gate, edition, kind, computer });
  const off = (reason: Extract<PlanGate, { state: "unsupported" }>["reason"]) =>
    ({ state: "unsupported", reason }) as const;

  test("on the Cloud each reason says what the computer is doing, and that it comes back by itself", () => {
    expect(line(off("not_installed"), "cloud")).toEqual({
      text: "O Codex está sendo instalado no Computador da Acme. Isto muda sozinho quando terminar.",
      rechecks: true,
    });
    const runner =
      "O programa do agentes.chat no Computador da Acme está desatualizado e a atualização já está a caminho. Isto muda sozinho quando ela terminar.";
    expect(line(off("runner_old"), "cloud")).toEqual({ text: runner, rechecks: true });
    expect(line(off("keys"), "cloud")).toEqual({ text: runner, rechecks: true });
    expect(line(off("exec_off"), "cloud", "claude_code")).toEqual({
      text: "O Computador da Acme ainda não consegue rodar o Claude Code. Já estamos cuidando, e isto muda sozinho.",
      rechecks: true,
    });
    expect(line(off("no_computer"), "cloud")?.text).toBe(
      "O Computador da Acme está ficando pronto. Isto muda sozinho quando terminar.",
    );
    expect(line({ state: "offline" }, "cloud")).toEqual({
      text: "O Computador da Acme está reiniciando ou se reconectando. Isto muda sozinho quando ele voltar.",
      rechecks: true,
    });
  });

  test("a program not allowed there says it's on our side, and looks again only when asked", () => {
    expect(line(off("tool_off"), "cloud")).toEqual({
      text: "O Codex ainda não está liberado no Computador da Acme. Isso é do nosso lado: tente de novo mais tarde.",
      rechecks: false,
    });
  });

  test("a computer that hasn't said what it has reads as looking, on any setup, and asks again", () => {
    const looking = { text: pt("brain.reasons.not_reported", { computer }), rechecks: true };
    expect(looking.text).not.toContain("instal");
    expect(line(off("not_reported"), "cloud")).toEqual(looking);
    expect(line(off("not_reported"), "selfhost")).toEqual(looking);
    // Past the wait it says nothing is coming, with the other ways on.
    const late = { state: "unsupported", reason: "not_reported", overdue: true } as const;
    expect(line(late, "cloud")?.text).toBe(pt("aiAccounts.connect.needsCloud.stuck", { computer, program: "Codex" }));
    expect(line(late, "cloud")?.rechecks).toBe(false);
  });

  test("the Cloud's computer that never reached the agent offers no computer to connect: nobody connects one there", () => {
    const text = pt("aiAccounts.connect.needsCloud.stuck", { computer, program: "Codex" });
    expect(line({ state: "missing" }, "cloud")).toEqual({ text, rechecks: false });
    expect(line({ state: "missing" }, "selfhost")).toBeNull();
  });

  test("a workspace on hold says the hold, not what the computer would be doing", () => {
    const say = (gate: PlanGate) => gateLine(pt, { gate, edition: "cloud", kind: "codex", computer, hold: "On hold" });
    for (const gate of [off("not_installed"), off("not_reported"), { state: "offline" } as const])
      expect(say(gate)).toEqual({ text: "On hold", rechecks: false });
    expect(say({ state: "ready" })).toBeNull();
  });

  test("self-host keeps its reasons, with the way to allow a program on the person's own computer", () => {
    expect(line(off("not_installed"), "selfhost")).toEqual({
      text: "O Codex não está instalado no Computador da Acme.",
      rechecks: false,
    });
    // The cause alone: its way out is the button beside it, never a path to a settings screen in the sentence.
    expect(line(off("tool_off"), "selfhost")?.text).toBe("O Codex está desligado no Computador da Acme.");
    expect(line(off("keys"), "selfhost")?.text).toBe(pt("aiAccounts.connect.needs.keys"));
    expect(line({ state: "offline" }, "selfhost")).toEqual({
      text: pt("brain.offline", { computer }),
      rechecks: true,
    });
  });

  test('a computer a person connected to the Cloud is theirs: its words are self-host\'s, never "on our side"', () => {
    const say = (gate: PlanGate, kind: "connected" | "managed") =>
      gateLine(pt, { gate, edition: "cloud", kind: "codex", computer, machine: { kind } })?.text;
    expect(say(off("tool_off"), "connected")).toBe("O Codex está desligado no Computador da Acme.");
    expect(say(off("not_installed"), "connected")).toBe("O Codex não está instalado no Computador da Acme.");
    expect(say({ state: "offline" }, "connected")).toBe(pt("brain.offline", { computer }));
    expect(say(off("tool_off"), "managed")).toContain("Isso é do nosso lado");
  });

  test("any other gate has no line", () => {
    for (const gate of [{ state: "ready" }, { state: "loading" }] as const) expect(line(gate, "cloud")).toBeNull();
    expect(gateRechecks({ state: "locked", who: "computer" }, "cloud")).toBe(false);
  });
});

describe("a card says the real cause, not that the agent has no AI", () => {
  const instance = i18next.createInstance();
  void instance.init({ lng: "pt-BR", fallbackLng: "en", resources, initAsync: false });
  const pt = instance.t.bind(instance) as TFunction;
  const meta = (reason: string, extra: Record<string, unknown> = {}) => ({
    bodyCode: "no_ai",
    noAi: { agentId: "ada", forUserId: null, reason, intent: "task", runId: "r1", ...extra },
  });
  const card = (reason: string, extra?: Record<string, unknown>) => noAiCardOf(meta(reason, extra));

  test("Connect signs a plan in for the person's own agents, the right hand and the ones they manage; nobody else's", () => {
    const joaos = { ownerUserId: "u-joao" };
    expect(connectsPlanFor(joaos, "u-joao")).toBe(true);
    // A workspace admin on João's agent: a plan of his own, lent to it, never "ask an admin".
    expect(connectsPlanFor({ ...joaos, canManage: true }, "u-walter")).toBe(true);
    // A plain member on João's agent: who connects it instead.
    expect(connectsPlanFor({ ...joaos, canManage: false }, "u-bia")).toBe(false);
    expect(connectsPlanFor(joaos, "u-bia")).toBe(false);
    expect(connectsPlanFor({ ownerUserId: "u-joao", builtin: "right_hand" }, "u-bia")).toBe(true);
    expect(connectsPlanFor(undefined, "u-bia")).toBe(false);
    expect(connectsPlanFor(joaos, null)).toBe(false);
    // An agent a role answers for: whoever holds the role connects it, as the server says (`owns`).
    const support = { ownerUserId: null, ownerRoleId: "r-support", owns: true };
    expect(connectsPlanFor(support, "u-bia")).toBe(true);
    expect(mayConnectAi(support, "u-bia", { permissions: [] })).toBe(true);
    expect(connectsPlanFor({ ...support, owns: false }, "u-bia")).toBe(false);
  });

  test("one flow opens four ways: for who waits, as an add, on the workspace's key, or saying who sets it", () => {
    const joaos = { ownerUserId: "u-joao" };
    const none = { permissions: [] };
    const ask = { adds: false, waits: false };
    expect(connectWay({ ...ask, one: joaos }, "u-joao", none)).toBe("connect");
    // Someone else's agent: the workspace's key for whoever adds keys, else who sets it.
    expect(connectWay({ ...ask, one: joaos }, "u-bia", { permissions: ["manage_credentials"] })).toBe("key");
    expect(connectWay({ ...ask, one: joaos }, "u-bia", none)).toBe("locked");
    // For a team or for nobody: whether one of the person's own waits.
    expect(connectWay({ ...ask, waits: true }, "u-bia", none)).toBe("connect");
    expect(connectWay(ask, "u-bia", none)).toBe("add");
    // Asked for as an add, it is one whoever waits.
    expect(connectWay({ adds: true, one: joaos, waits: true }, "u-joao", none)).toBe("add");
  });

  test("Connect is for who can: the agent's owner, who manages it or keys, nobody else", () => {
    const agent = { ownerUserId: "u1" };
    expect(mayConnectAi(agent, "u1", { permissions: [] })).toBe(true);
    // Who manages it, as the server sends the agent to them (`canManage`, ADR 0085 addendum of 2026-11-17).
    expect(mayConnectAi({ ...agent, canManage: true }, "u2", { permissions: ["manage_agents"] })).toBe(true);
    // "Edit agents" alone doesn't reach someone's private agent.
    expect(mayConnectAi({ ...agent, canManage: false }, "u2", { permissions: ["manage_agents"] })).toBe(false);
    expect(mayConnectAi(agent, "u2", { permissions: ["manage_credentials"] })).toBe(true);
    expect(mayConnectAi(agent, "u2", { permissions: ["post"] })).toBe(false);
    expect(mayConnectAi(null, null, { permissions: [] })).toBe(false);
    // The right hand: any member, for their own plan.
    const lodi = { ownerUserId: "u1", builtin: "right_hand" as const };
    expect(mayConnectAi(lodi, "u2", { permissions: [] })).toBe(true);
    expect(mayConnectAi(lodi, null, { permissions: [] })).toBe(false);
    // Adding one, whoever for: a key, an agent to make, an agent of theirs, or the right hand on their own plan.
    const plain = { permissions: ["read", "post"] };
    expect(hasAiToAdd(plain, "u2", [agent])).toBe(false);
    expect(hasAiToAdd(plain, "u1", [agent])).toBe(true);
    expect(hasAiToAdd(plain, "u2", [agent, lodi])).toBe(true);
    expect(hasAiToAdd({ permissions: ["create_agents"] }, "u2", [])).toBe(true);
    expect(hasAiToAdd({ permissions: ["manage_credentials"] }, "u2", [])).toBe(true);
    expect(planLineFix("plan_not_shared", lodi, "u1", { permissions: [] })).toBe("connectMine");
    expect(planLineFix("plan_limit", lodi, "u1", { permissions: [] })).toBe("useKey");
    expect(planLineFix("plan_limit", { ...lodi, canManage: true }, "u2", { permissions: ["manage_agents"] })).toBe(
      "useKey",
    );
    expect(planLineFix("plan_limit", lodi, "u2", { permissions: [] })).toBe("connectMine");
    expect(planLineFix("plan_limit", null, "u2", { permissions: [] })).toBeNull();
    // A guard's stop is one turn, not the plan: trying again, for anyone, never a key.
    expect(planLineFix("plan_tools", lodi, "u1", { permissions: ["manage_credentials"] })).toBe("retry");
    expect(planLineFix("plan_tools", null, "u2", { permissions: [] })).toBe("retry");
    expect(pt(planLineKey("plan_tools"), { name: "Lodi" })).toBe(
      "Lodi parou: a IA do plano tentou usar uma ferramenta fora do agentes.chat.",
    );
  });

  test("its computer with no such CLI, or no computer: the card and the agent's note each say so", () => {
    expect(card("cli_missing")?.missing).toBe("cli_missing");
    expect(card("no_computer")?.missing).toBe("no_computer");
    expect(card("no_key")?.missing).toBeUndefined();
    expect(pt(noAiLineKey(card("cli_missing") as NoAiCard), { name: "Ada" })).toBe(
      "Ada não vai responder: o programa da IA não está instalado no computador.",
    );
    expect(pt(noAiLineKey(card("no_computer") as NoAiCard), { name: "Ada" })).toBe(
      "Ada não vai responder: a IA precisa de um computador e não há nenhum.",
    );
    expect(noAiLineKey(card("no_key") as NoAiCard)).toBe("noAi.agent");
    expect(noAiLineKey(card("not_signed_in") as NoAiCard)).toBe("noAi.signedOut");
    // Its provider put its account on hold: the card says so, and Connect picks another account.
    expect(card("account_on_hold")?.missing).toBe("account_on_hold");
    expect(pt(noAiLineKey(card("account_on_hold") as NoAiCard), { name: "Ada" })).toBe(
      "Ada não vai responder: a conta com que pensa está em\u00a0espera.",
    );
    const status = (reason: AiStatus["agents"][number]["reason"]) =>
      noAiStatusKey({ any: true, agents: [{ agentId: "a", state: "no_ai", reason }] }, "a");
    expect(status("cli_missing")).toBe("noAi.cliMissing");
    expect(status("not_signed_in")).toBe("noAi.signedOut");
    expect(status("no_key")).toBe("noAi.agent");
    expect(serverBody(pt, "…", meta("cli_missing"))).toBe(
      "Ainda não consigo responder: o programa da minha IA não está instalado no meu computador.",
    );
    expect(serverBody(pt, "…", meta("no_computer"))).toBe(
      "Ainda não consigo responder: minha IA precisa de um computador e não tenho nenhum.",
    );
  });

  test("the right hand: a model's own limit or region, and commands off, each with its cause", () => {
    expect(card("model_limit", { model: "Kimi K2" })).toMatchObject({ planLine: "model_limit", model: "Kimi K2" });
    expect(pt("noAi.rightHand.model_limit", { name: "Lodi", model: "Kimi K2" })).toBe(
      "Lodi não consegue responder agora: o Kimi K2 chegou ao limite dele no plano. Os outros modelos do plano continuam funcionando.",
    );
    expect(serverBody(pt, "…", meta("model_limit", { model: "Kimi K2" }))).toBe(
      "Agora não consigo responder: o Kimi K2 chegou ao limite dele no meu plano.",
    );
    expect(serverBody(pt, "…", meta("model_region", { model: "GLM 5" }))).toBe(
      "Não consigo responder: o GLM 5 precisa da região Global ligada no OpenCode (Settings\u00a0›\u00a0Privacy).",
    );
    expect(card("commands_off")?.planLine).toBe("commands_off");
    expect(serverBody(pt, "…", meta("commands_off"))).toBe(
      "Agora não consigo responder: os comandos estão desligados no computador do meu plano.",
    );
  });

  test("every plan here serves only someone else: whose they are, and the person's own plan as the way out", () => {
    const lodi = { ownerUserId: "u1", builtin: "right_hand" as const };
    expect(card("plans_not_yours", { owner: "Walter Souza", plan: "Claude" })).toMatchObject({
      planLine: "plans_not_yours",
      owner: "Walter",
      plan: "Claude",
    });
    expect(planLineFix("plans_not_yours", lodi, "u2", { permissions: ["manage_agents"] })).toBe("connectMine");
    expect(pt("noAi.rightHand.plans_not_yours", { owner: "Walter", plan: "Claude" })).toBe(
      "O Claude daqui é só de Walter. Conecte o seu e eu respondo.",
    );
    expect(serverBody(pt, "…", meta("plans_not_yours", { owner: "Walter Souza", plan: "Claude" }))).toBe(
      "O Claude daqui é só de Walter. Conecte o seu e eu respondo.",
    );
    const status: AiStatus = {
      any: true,
      agents: [{ agentId: "lodi", state: "no_ai", reason: "plans_not_yours", owner: "Walter Souza", plan: "Claude" }],
    };
    const whose = plansNotYoursOf(status, "lodi");
    expect(whose).toEqual({ owner: "Walter", plan: "Claude" });
    expect(pt("noAi.notYours.receipt", whose ?? {})).toBe("Ninguém vai responder: o Claude é só de Walter");
    expect(plansNotYoursOf(status, "other")).toBeNull();
  });

  test("the right hand's run nobody asked for never says to connect your plan: only a key, for who sets its AI", () => {
    expect(card("plan_unattended")?.planLine).toBe("plan_unattended");
    expect(pt("noAi.rightHand.plan_unattended", { name: "Bento" })).toBe(
      "Bento não respondeu: o pedido não veio de uma pessoa, e o plano do workspace só atende o próprio dono.",
    );
    expect(serverBody(pt, "…", meta("plan_unattended"))).toBe(
      "Não respondi: o pedido não veio de uma pessoa, e o plano do workspace só atende o próprio dono.",
    );
    const rightHand = { ownerUserId: "u1", builtin: "right_hand" as const };
    expect(planLineFix("plan_unattended", rightHand, "u1", { permissions: [] })).toBe("useKey");
    // Who manages it (the server's `canManage` on the right hand).
    expect(
      planLineFix("plan_unattended", { ...rightHand, canManage: true }, "u2", { permissions: ["manage_agents"] }),
    ).toBe("useKey");
    // A member's own plan never answers it: no Connect for them.
    expect(planLineFix("plan_unattended", rightHand, "u2", { permissions: [] })).toBeNull();
  });

  test("a wait that doesn't pass by itself names its cause and who fixes it", () => {
    const wait = (code: string) => ({
      bodyCode: "brain_unavailable",
      bodyParams: { brain: "Codex" },
      brainUnavailable: { brain: "codex", code, machineId: "m1", agentId: "ada" },
    });
    expect(serverBody(pt, "…", wait("machine_paused"))).toBe(
      "O computador em que o Codex roda está pausado. Respondo quando ele for retomado.",
    );
    for (const code of ["exec_disabled", "tool_off"])
      expect(serverBody(pt, "…", wait(code))).toBe(
        "O Codex está desligado no meu computador. Respondo quando quem cuida dele ligar.",
      );
    // Its CLI at a version agentes.chat holds back reads the same: a program there to update.
    for (const code of ["runner_outdated", "codex_too_old", "cli_outdated"])
      expect(serverBody(pt, "…", wait(code))).toBe(
        "O programa no meu computador precisa ser atualizado para o Codex responder. Respondo assim que ele for atualizado.",
      );
    // With how to update it, where the note says: by the app there, or by the command for a computer without it.
    const outdated =
      "O programa no meu computador precisa ser atualizado para o Codex responder. Respondo assim que ele for atualizado.";
    const updated = (update: unknown, code = "runner_outdated") => {
      const meta = wait(code);
      return serverBody(pt, "…", { ...meta, brainUnavailable: { ...meta.brainUnavailable, update } });
    };
    expect(updated({ way: "app", computer: "PC da Nina" })).toBe(
      `${outdated}\n\nA versão nova do app do agentes.chat resolve isto. Para atualizar, abra as configurações do app em PC da Nina e vá em Atualizações.`,
    );
    expect(updated({ way: "command", computer: "PC da Nina" })).toBe(
      `${outdated}\n\nA versão nova do programa do agentes.chat resolve isto. Para atualizar, rode \`agentes-runner update\` em PC da Nina.`,
    );
    expect(updated({ way: "installer", computer: "servidor" })).toBe(
      `${outdated}\n\nA versão nova do programa do agentes.chat resolve isto. Para atualizar, rode de novo o comando de instalação em servidor, como root.`,
    );
    // A way or a computer it can't tell, or another wait: the line alone.
    for (const update of [null, { way: "app" }, { way: "later", computer: "PC da Nina" }])
      expect(updated(update)).toBe(outdated);
    expect(updated({ way: "app", computer: "PC da Nina" }, "machine_paused")).toBe(
      "O computador em que o Codex roda está pausado. Respondo quando ele for retomado.",
    );
    expect(serverBody(pt, "…", wait("plan_not_owner"))).toBe(
      "O Codex pensaria com um plano que não é do meu dono, então não uso. Conecte a conta do meu dono na minha página.",
    );
    // Its computer online, its shared Claude login refused there: what can't run, and the way out.
    expect(serverBody(pt, "…", wait("shared_login_off"))).toBe(
      "Meu computador não consegue usar o login do Claude para todos os agentes agora. Respondo assim que conseguir. Se continuar falhando, conecte o Claude de novo em Contas de IA.",
    );
    // Its computer gone still waits for it to come back.
    expect(serverBody(pt, "…", wait("machine_offline"))).toBe(
      "O Codex não está disponível agora. Respondo quando ele voltar.",
    );
  });
});

describe("a notification of a body the server wrote", () => {
  const instance = i18next.createInstance();
  void instance.init({ lng: "pt-BR", fallbackLng: "en", resources, initAsync: false });

  test("reads in the person's language; a person's own words stay as they came", () => {
    const text = "I can't answer yet: I have no AI connected.";
    expect(latestText(instance.t, { text, meta: { bodyCode: "no_ai", noAi: { reason: "none" } } })).toBe(
      "Ainda não consigo responder: não tenho uma IA conectada.",
    );
    expect(latestText(instance.t, { text: "olha isso" })).toBe("olha isso");
    expect(latestText(instance.t, {})).toBeUndefined();
  });
});

describe("the right hand's stand-in line (ADR 0137 §7, amended 2026-11-15)", () => {
  const line = {
    bodyCode: "right_hand_stand_in",
    bodyParams: { via: "Acme OpenAI", plan: "Claude Max", why: "needsComputer", viaKind: "key" },
    noAi: {
      agentId: "lodi",
      forUserId: "walter",
      reason: "no_computer",
      standIn: { via: "Acme OpenAI", plan: "Claude Max", why: "needsComputer", viaKind: "key" },
      runId: "r",
    },
  };
  test("is a line, never a no-AI card: no banner, no Connect", () => {
    expect(isStandInLine(line)).toBe(true);
    expect(noAiCardOf(line)).toEqual({
      agentId: "lodi",
      forUserId: null,
      intent: "task",
      standIn: { via: "Acme OpenAI", plan: "Claude Max", why: "needsComputer", viaKind: "key" },
    });
    expect(noAiCardShown(line)).toBeNull();
    const card = { bodyCode: "no_ai", noAi: { agentId: "lodi", reason: "no_key" } };
    expect(isStandInLine(card)).toBe(false);
    expect(noAiCardShown(card)).not.toBeNull();
    // An unknown reason still reads as a line, and one from before `viaKind` reads as another plan.
    const old = noAiCardOf({ noAi: { agentId: "lodi", standIn: { via: "K", plan: "P", why: "??" } } })?.standIn;
    expect(old).toMatchObject({ why: "cant", viaKind: "plan" });
    expect(old && standInKey(old)).toBe("chat.standIn.plan.cant");
  });
  test("its words in the reader's language, in previews too", () => {
    expect(serverBody(enT, "Answered…", line, "en")).toBe(
      "The Claude Max account needs a computer, so I answered with the workspace's API key (billed by use).",
    );
  });
  test("the plans it can't think with: a computer's own sign-in, and an account on a computer that is away", () => {
    const mac = { machineId: "mac", name: "MacBook", online: true, own: { claude_code: { plan: "max" } } };
    const laptop = { machineId: "lap", name: "Laptop", online: false };
    const acct = (id: string, machineId: string, status = "active") =>
      ({ id, machineId, computer: machineId, status, kind: "claude_code" }) as never;
    const out = rightHandUnusable({
      computers: [mac, laptop] as AiComputer[],
      accounts: [acct("on-mac", "mac"), acct("on-lap", "lap"), acct("out", "lap", "signed_out")],
    });
    expect(out.map((u) => [u.id, u.why])).toEqual([
      ["mac:claude_code", "computerOnly"],
      ["on-lap", "away"],
    ]);
    expect(rightHandUnusable(undefined)).toEqual([]);
  });

  test("an account signed in once per agent is one row, and none while one of its logins is the one in use", () => {
    const laptop = { machineId: "lap", name: "Laptop", online: false };
    const login = (id: string) =>
      ({ id, machineId: "lap", computer: "Laptop", status: "active", kind: "claude_code", sameAs: "a1" }) as never;
    const view = { computers: [laptop] as AiComputer[], accounts: [login("a1"), login("a2"), login("a3")] };
    expect(rightHandUnusable(view).map((u) => [u.id, u.ids])).toEqual([["a1", ["a1", "a2", "a3"]]]);
    expect(rightHandUnusable(view, "a2")).toEqual([]);
  });
});

describe("a plan that doesn't run on the computer's system says so before it is picked", () => {
  const off = { ...option("codex"), kind: "antigravity", available: false, reason: "system" } as never;
  const windows = brain({ computer: { machineId: "m1", name: "Desktop", online: true, os: "windows" } });

  test("the gate carries the system, and the picker names it", () => {
    const g = gate({ choice: "gemini", brain: { ...windows, options: [option("claude_code"), off] } });
    expect(g).toEqual({ state: "unsupported", reason: "system", os: "windows" });
    expect(planOffSystem(enT, g)).toBe("Windows");
    expect(enT("connectAi.offSystem", { system: planOffSystem(enT, g) })).toBe("Doesn't run on Windows yet");
    // Every other reason says nothing there: its panel says why.
    expect(planOffSystem(enT, gate())).toBeNull();
    expect(planOffSystem(enT, { state: "unsupported", reason: "not_installed" })).toBeNull();
  });

  test("with no agent yet, the computer they'd sign in on says it too", () => {
    const pc: AiComputer = {
      ...MAC,
      os: "windows",
      brains: { claude_code: true, codex: true, antigravity: false },
      off: { antigravity: "system" },
    };
    const { gate: g } = planGateWithoutAgent({ choice: "gemini", edition: "selfhost", setup: null, computers: [pc] });
    expect(planOffSystem(enT, g)).toBe("Windows");
  });

  test("closed, the other plans' row names those that don't run there, and says nothing when they all do", () => {
    const on = (plans: PlanChoice[]) => (choice: PlanChoice) => (plans.includes(choice) ? "Windows" : null);
    expect(othersOffSystem(enT, on(["cursor"]))).toBe("Cursor doesn't run on Windows yet");
    expect(othersOffSystem(enT, on(["cursor", "devin"]))).toBe("Cursor and Devin don't run on Windows yet");
    // The first two have rows of their own, which say it themselves.
    expect(othersOffSystem(enT, on(["claude", "chatgpt"]))).toBeUndefined();
  });
});

describe("noAiReceiptLine", () => {
  const say = (why: Parameters<typeof noAiReceiptLine>[0]) => {
    const line = noAiReceiptLine(why);
    return line ? { text: enT(line.key, { name: "Lodi", model: line.model }), connect: line.connect } : null;
  };

  test("a plan it has that can't think there says why, with no Connect: another account wouldn't start it", () => {
    expect(say({ code: "cli_failed" })).toEqual({
      text: "Lodi can't answer now: the plan's AI stopped with an error.",
      connect: false,
    });
    expect(say({ code: "plan_limit" })?.connect).toBe(false);
    expect(say({ code: "model_limit", params: { model: "GPT-5.5" } })?.text).toContain("GPT-5.5");
  });

  test("a missing piece says which and keeps Connect; a plan that isn't this person's keeps Connect too", () => {
    expect(say({ code: "cli_missing" })).toEqual({
      text: enT("noAi.cliMissing", { name: "Lodi" }),
      connect: true,
    });
    expect(say({ code: "plan_not_shared" })?.connect).toBe(true);
    expect(say({ code: "account_on_hold" })).toEqual({
      text: enT("noAi.accountOnHold", { name: "Lodi" }),
      connect: true,
    });
  });

  test("no AI at all, no reason, or one it can't word: the plain line", () => {
    expect(noAiReceiptLine(undefined)).toBeNull();
    expect(noAiReceiptLine({ code: "no_key" })).toBeNull();
    expect(noAiReceiptLine({ code: "plans_not_yours" })).toBeNull();
    expect(noAiReceiptLine({ code: "model_limit" })).toBeNull();
  });
});
