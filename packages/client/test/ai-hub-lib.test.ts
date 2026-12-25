import { describe, expect, test } from "bun:test";
import type { TFunction } from "i18next";
import type { Agent, AiHub, AiHubAccount, AiStatus } from "../src/api/types";
import {
  accountAgentIds,
  hubBlocks,
  hubHasAi,
  hubNotes,
  idleAgents,
  keyAgents,
  leadLogin,
  usesButton,
} from "../src/lib/ai-hub";

const NOW = Date.parse("2026-12-21T12:00:00.000Z");
const AT = new Date(NOW).toISOString();
const usage = (usedPercent: number, at = AT) => ({
  windows: [{ kind: "five_hour" as const, usedPercent, resetsAt: "2026-12-21T15:00:00.000Z" }],
  source: "probe" as const,
  at,
});
const account = (id: string, over: Partial<AiHubAccount> = {}): AiHubAccount => ({
  id,
  kind: "claude_code",
  label: id,
  email: `${id}@example.com`,
  plan: "max",
  status: "active",
  ownerId: "ana",
  ownerName: "Ana",
  mine: true,
  usedBy: [],
  usedByIds: [],
  usage: null,
  provider: null,
  keyHint: null,
  machineId: "mac",
  computer: "MacBook",
  permissions: {
    manage: { mode: "admins", userIds: [], roleIds: [] },
    use: { mode: "everyone", userIds: [], roleIds: [] },
    reply: { mode: "owner", userIds: [], roleIds: [] },
  },
  rights: { canManage: true, canSetManage: true, canUse: true, canReplyAll: true },
  ...over,
});

describe("Contas in order", () => {
  test("the viewer's own first, then everyone else's, an account's logins together", () => {
    const blocks = hubBlocks(
      [
        account("theirs", { mine: false, ownerId: "joao" }),
        account("one", { sameAs: "one", usedByIds: ["ada"] }),
        account("other", { kind: "codex" }),
        account("two", { sameAs: "one", usedByIds: ["bia", "ada"] }),
      ],
      "ana",
    );
    expect(blocks.map((b) => b.map((a) => a.id))).toEqual([["one", "two"], ["other"], ["theirs"]]);
    expect(accountAgentIds(blocks[0] ?? [])).toEqual(["ada", "bia"]);
  });

  test("the login its agents share speaks for the account", () => {
    expect(leadLogin([account("one"), account("two", { shared: true })]).id).toBe("two");
    expect(leadLogin([account("one"), account("two")]).id).toBe("one");
  });
});

test("a row's button says who uses it, offers it to nobody it can't take, and its name holds its words", () => {
  const t = ((key: string, p?: Record<string, unknown>) => (p ? `${key} ${JSON.stringify(p)}` : key)) as TFunction;
  expect(usesButton(t, { name: "Work", count: 0, usable: false })).toBeNull();
  // Signed out with agents still on it: they are what there is to move.
  expect(usesButton(t, { name: "Work", count: 2, usable: false })?.label).toBe('aiFlow.agents {"count":2}');
  expect(usesButton(t, { name: "Work", count: 2, usable: true })?.said).toContain('aiFlow.agents {"count":2}');
  expect(usesButton(t, { name: "Work", count: 0, usable: true })).toEqual({
    label: "aiFlow.addAgents",
    said: 'aiFlow.who {"name":"Work"} aiFlow.addAgents',
  });
});

test("a key's agents are the ones that think with it now: one moved to a plan keeps its key and doesn't count", () => {
  const on = (id: string, kind?: string) =>
    ({ id, name: id, ...(kind ? { brain: { kind, model: null } } : {}) }) as Agent;
  const key = { usedBy: ["ada", "caio", "lodi", "old", "hidden"].map((id) => ({ id, name: id })) };
  const agents = [on("ada", "model"), on("caio", "claude_code"), on("lodi", "model"), on("old")];
  // One the viewer isn't shown, or an older server says nothing of, is as the key's list has it.
  expect(keyAgents(key, agents).map((a) => a.id)).toEqual(["ada", "lodi", "old", "hidden"]);
  expect(keyAgents({}, agents)).toEqual([]);
});

describe("what needs a press", () => {
  const work = account("work", { usedByIds: ["ada", "bia"] });

  test("nothing while its agents think, nor for an account nobody uses", () => {
    expect(hubNotes([[work]], NOW)).toEqual({ out: null, full: null });
    const idle = [account("a", { status: "signed_out" }), account("b", { usage: usage(100) })];
    expect(
      hubNotes(
        idle.map((a) => [a]),
        NOW,
      ),
    ).toEqual({ out: null, full: null });
  });

  test("signed out: only the viewer's own, since nobody else signs in to it", () => {
    const out = { ...work, status: "signed_out" as const };
    expect(hubNotes([[out]], NOW).out?.id).toBe("work");
    expect(hubNotes([[{ ...out, mine: false }]], NOW).out).toBeNull();
  });

  test("at its limit: to the same maker first, then the one with the most room, one not known last", () => {
    const full = { ...work, usage: usage(100) };
    const free = (...others: AiHubAccount[]) => hubNotes([[full], ...others.map((a) => [a])], NOW).full?.free?.id;
    const gpt = account("gpt", { kind: "codex", usage: usage(5) });
    const busy = account("busy", { usage: usage(60) });
    const calm = account("calm", { usage: usage(20) });
    expect(free(gpt, account("unknown"), busy, calm)).toBe("calm");
    expect(free(gpt, account("unknown"))).toBe("unknown");
    expect(free(gpt)).toBe("gpt");
    expect(hubNotes([[full]], NOW).full).toMatchObject({ agentIds: ["ada", "bia"], free: null });
  });

  test("never one that can't take them: full too, held, signed out, elsewhere, someone else's", () => {
    const full = { ...work, usage: usage(100) };
    const no = [
      account("full", { usage: usage(100) }),
      account("held", { hold: { reason: "account_disabled" } as unknown as NonNullable<AiHubAccount["hold"]> }),
      account("out", { status: "signed_out" }),
      account("away", { machineId: "mini" }),
      account("theirs", { mine: false, ownerId: "joao" }),
    ];
    expect(hubNotes([[full], ...no.map((a) => [a])], NOW).full?.free).toBeNull();
  });

  test("the newest reading of its logins is what counts", () => {
    const old = account("one", { usedByIds: ["ada"], usage: usage(100, "2026-12-21T11:00:00.000Z") });
    expect(hubNotes([[old, account("two", { usage: usage(3) })]], NOW).full).toBeNull();
  });
});

describe("the agents with no AI", () => {
  const agent = (id: string, over: Partial<Agent> = {}) => ({ id, name: id, ownerUserId: "ana", ...over }) as Agent;
  const status = (...idle: string[]) =>
    ({ any: true, agents: idle.map((agentId) => ({ agentId, state: "no_ai", reason: "no_key" })) }) as AiStatus;
  const hand = agent("lodi", { builtin: "right_hand", ownerUserId: null });

  test("the viewer's own, the right hand asked alone once the others have theirs", () => {
    const agents = [agent("ada"), hand, agent("caio", { ownerUserId: "joao" })];
    const both = idleAgents(agents, status("ada", "lodi", "caio"), "ana");
    expect(both.idle.map((a) => a.id)).toEqual(["ada", "lodi"]);
    expect(both.asked.map((a) => a.id)).toEqual(["ada"]);
    expect(idleAgents(agents, status("lodi"), "ana").asked.map((a) => a.id)).toEqual(["lodi"]);
  });

  test("one whose account the viewer can sign in to again waits for that; a held one or someone else's needs another", () => {
    const agents = [agent("ada"), agent("bia"), agent("caio"), agent("davi")];
    const out = (agentId: string, over: object) => ({
      agentId,
      state: "no_ai",
      reason: "not_signed_in",
      signedOut: { accountId: "work", label: "Trabalho", machineId: "mac", ownerUserId: "ana", ...over },
    });
    const waiting = {
      any: false,
      agents: [
        out("ada", {}),
        out("bia", { hold: {} }),
        out("caio", { ownerUserId: "joao" }),
        { agentId: "davi", state: "no_ai", reason: "no_key" },
      ],
    } as AiStatus;
    expect(idleAgents(agents, waiting, "ana").idle.map((a) => a.id)).toEqual(["bia", "caio", "davi"]);
  });

  test("one of what is here can think for them, or nothing can", () => {
    const hub = (over: Partial<AiHub>) => ({ accounts: [], keys: [], ...over }) as unknown as AiHub;
    expect(hubHasAi(hub({}))).toBe(false);
    expect(hubHasAi(hub({ accounts: [account("a")] }))).toBe(true);
    expect(hubHasAi(hub({ accounts: [account("a", { status: "signed_out" })] }))).toBe(false);
    expect(hubHasAi(hub({ keys: [{ id: "k" }] as unknown as AiHub["keys"] }))).toBe(true);
  });
});
