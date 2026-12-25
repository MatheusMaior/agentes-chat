import { afterEach, describe, expect, test } from "bun:test";
import { resources } from "@agenteschat/i18n";
import i18next, { type TFunction } from "i18next";
import type { Agent } from "../src/api/types";
import type { CallAgentAi, CallAiCode } from "../src/calls/types";
import {
  callAiAsk,
  callAiBefore,
  callAiFix,
  callAiFor,
  callAiLine,
  callAiShort,
  callAiSilent,
  recapWhy,
} from "../src/lib/call-ai";
import type { can } from "../src/lib/permissions";

const say = (lng: string): TFunction => {
  const i = i18next.createInstance();
  void i.init({ lng, resources, initAsync: false });
  return i.t.bind(i);
};
const t = say("en");

type Org = Parameters<typeof can>[0];
const member = { permissions: [] } as unknown as Org;
const admin = { permissions: ["manage_credentials"] } as unknown as Org;
const ada = { id: "ada", name: "Ada", ownerUserId: "ana" } as Agent;
const lodi = { id: "lodi", name: "Lodi", builtin: "right_hand" } as Agent;
const nameOf = (id: string) => ({ ana: "Ana Example", bo: "Bo Example" })[id];

describe("why a call's recap has no summary", () => {
  const why = (ai: CallAgentAi | null, state: "writing" | "failed" = "failed", me = "ana", org = member, agent = ada) =>
    recapWhy(t, { state, ...(ai ? { ai: { ...ai, agentId: "ada" } } : {}) }, agent, me, org, now);
  let now: Parameters<typeof recapWhy>[5];
  afterEach(() => {
    now = undefined;
  });

  test("an AI connected since is no longer the reason, nor is one offered", () => {
    now = "no_ai";
    expect(why({ code: "no_ai", reason: "no_key" }).connect).toBe(true);
    for (now of ["ready", "waiting"] as const)
      expect(why({ code: "no_ai", reason: "no_key" })).toEqual({
        text: "The recap couldn't be written",
        connect: false,
      });
    now = "ready";
    expect(why({ code: "limit" }).text).toBe("No recap: the agents' AI reached its limit.");
  });

  test("no AI or its limit: said in one sentence, and connecting one is offered to who may", () => {
    const none = "No recap: no agent in the call has an AI connected.";
    expect(why({ code: "no_ai", reason: "no_key" })).toEqual({ text: none, connect: true });
    expect(why({ code: "no_ai", reason: "not_signed_in" }, "failed", "bo")).toEqual({ text: none, connect: false });
    expect(why({ code: "limit" }).text).toBe("No recap: the agents' AI reached its limit.");
    expect(why({ code: "limit" }, "writing")).toEqual({
      text: "The recap comes when the agents' AI limit resets.",
      connect: true,
    });
  });

  test("anything else is only that it couldn't be written; a computer that is away, while it is waited for", () => {
    const failed = { text: "The recap couldn't be written", connect: false };
    expect(why(null)).toEqual(failed);
    for (const ai of [{ code: "offline" }, { code: "budget" }, { code: "no_ai", reason: "runner_outdated" }] as const)
      expect(why(ai)).toEqual(failed);
    expect(why({ code: "offline", reason: "computer_away" }, "writing").text).toBe(
      "Ada can't answer now: the computer the plan is signed in on is away.",
    );
  });
});

describe("why an agent's AI can't answer in a call", () => {
  test("a cause with people is theirs alone; without, everyone's, and only then the agent goes silent", () => {
    const mine: CallAgentAi = { code: "not_yours", people: ["bo"] };
    expect(callAiFor(mine, "bo")).toBe(mine);
    expect(callAiFor(mine, "ana")).toBeNull();
    expect(callAiFor({ code: "no_ai" }, "ana")).toEqual({ code: "no_ai" });
    expect(callAiFor(null, "ana")).toBeNull();
    expect(callAiFor(undefined, "ana")).toBeNull();
    expect(callAiSilent(mine)).toBe(false);
    expect(callAiSilent({ code: "no_ai" })).toBe(true);
    expect(callAiSilent(null)).toBe(false);
  });

  test("the chip's words, short, with the time a limit ends", () => {
    const now = new Date(2030, 0, 2, 12, 0);
    const back = new Date(2030, 0, 2, 15, 0).toISOString();
    const words = (code: CallAiCode, tt = t, locale = "en") =>
      callAiShort(tt, { code, ...(code === "limit" ? { resetsAt: back } : {}) }, locale, { now });
    expect(words("no_ai")).toBe("No AI");
    expect(words("limit").replace(/\s/g, " ")).toBe("Out of limit · back at 3:00 PM");
    expect(words("budget")).toBe("Out of budget");
    expect(words("not_yours")).toBe("Can't answer you");
    expect(words("getting_ready")).toBe("Getting ready");
    expect(words("offline")).toBe("Offline");
    expect(words("failing")).toBe("AI not responding");
    expect(words("limit", say("pt-BR"), "pt-BR")).toBe("Sem limite · volta às 15:00");
    expect(words("failing", say("pt-BR"), "pt-BR")).toBe("IA sem resposta");
    // Its time unknown, or where there is no room for it.
    expect(callAiShort(t, { code: "limit" }, "en", { now })).toBe("Out of limit");
    expect(callAiShort(t, { code: "limit", resetsAt: back }, "en", { now, when: false })).toBe("Out of limit");
  });

  test("one sentence per cause, the reason choosing it, never one with a hole in it", () => {
    const line = (ai: CallAgentAi, agent = ada) => callAiLine(t, ai, agent, nameOf).replace(/\s/g, " ");
    expect(line({ code: "no_ai" })).toBe("Ada won't reply because she has no AI connected.");
    expect(line({ code: "no_ai", reason: "not_signed_in" })).toBe("Ada won't reply because her AI is signed out.");
    expect(line({ code: "no_ai", reason: "cli_missing" })).toContain("isn't installed on the computer");
    expect(line({ code: "no_ai", reason: "commands_off" })).toContain("commands are turned off");
    // Names a model the call doesn't say.
    expect(line({ code: "no_ai", reason: "model_off" })).toBe("Ada won't reply because she has no AI connected.");
    expect(line({ code: "limit" })).toBe("Ada can't answer now: the plan reached its limit.");
    expect(line({ code: "budget" })).toBe("Ada is out of budget.");
    expect(line({ code: "budget", people: ["bo"] })).toBe("You reached your AI usage limit for this month.");
    expect(line({ code: "offline" })).toContain("is away");
    expect(line({ code: "getting_ready" })).toContain("getting ready");
    expect(line({ code: "failing" })).toContain("didn't answer in time");
    const kept = { ...ada, brain: { planOwnerOnly: { ownerUserId: "ana", canOpen: false } } } as Agent;
    expect(line({ code: "not_yours", people: ["bo"] }, kept)).toBe("Ada answers only Ana, with Ana's plan.");
    expect(line({ code: "not_yours", people: ["bo"] }, lodi)).toContain("Connect your own plan to talk to Lodi");
    // Not its plan: whom it answers keeps them out.
    const some = { ...ada, canTalk: false, audience: { mode: "owner", userIds: [] } } as unknown as Agent;
    expect(line({ code: "not_yours", people: ["bo"] }, some)).toBe("Ada only replies to Ana Example.");
    const all: CallAiCode[] = ["no_ai", "limit", "budget", "not_yours", "getting_ready", "offline", "failing"];
    for (const lng of Object.keys(resources))
      for (const code of all)
        for (const agent of [ada, lodi]) {
          const words = callAiLine(say(lng), { code }, agent, nameOf);
          expect(words.length).toBeGreaterThan(5);
          expect(words).not.toMatch(/\{\{|noAi\.|call\.ai\./);
        }
  });

  test("the way out goes to whoever may take it; anyone else reads who can", () => {
    const managed = { ...ada, canManage: true } as Agent;
    expect(callAiFix({ code: "no_ai" }, ada, "ana", member)).toBe("connect");
    expect(callAiFix({ code: "no_ai" }, ada, "bo", member)).toBe("ask");
    expect(callAiFix({ code: "limit" }, ada, "bo", admin)).toBe("connect");
    // Anyone connects their own AI to the right hand.
    expect(callAiFix({ code: "no_ai" }, lodi, "bo", member)).toBe("connect");
    expect(callAiFix({ code: "not_yours", people: ["bo"] }, lodi, "bo", member)).toBe("connect");
    const kept = { ...ada, brain: { planOwnerOnly: { ownerUserId: "ana", canOpen: true } } } as Agent;
    expect(callAiFix({ code: "not_yours", people: ["bo"] }, kept, "bo", member)).toBe("share");
    expect(callAiFix({ code: "not_yours", people: ["bo"] }, ada, "bo", member)).toBeNull();
    expect(callAiFix({ code: "budget" }, managed, "bo", member)).toBe("budget");
    expect(callAiFix({ code: "budget" }, ada, "bo", member)).toBe("ask");
    expect(callAiFix({ code: "budget", people: ["bo"] }, managed, "bo", member)).toBe("ask");
    expect(callAiFix({ code: "offline" }, managed, "bo", member)).toBe("computer");
    expect(callAiFix({ code: "no_ai", reason: "runner_outdated" }, managed, "bo", member)).toBe("computer");
    expect(callAiFix({ code: "offline" }, ada, "bo", member)).toBe("ask");
    // Its owner, who manages no agents, picks its computer; the right hand's is each person's own to pick.
    expect(callAiFix({ code: "offline" }, ada, "ana", member)).toBe("computer");
    expect(callAiFix({ code: "offline" }, lodi, "bo", member)).toBe("computer");
    expect(callAiFix({ code: "budget" }, ada, "ana", member)).toBe("ask");
    expect(callAiFix({ code: "getting_ready" }, managed, "bo", admin)).toBeNull();
    expect(callAiFix({ code: "failing" }, managed, "bo", admin)).toBeNull();

    expect(callAiAsk(t, { code: "no_ai" }, ada, "Ana Example")).toContain("Ana, with their own plan");
    expect(callAiAsk(t, { code: "offline" }, ada, "Ana Example")).toBe("Ana or an admin can fix it.");
    // A budget is never its owner's to raise.
    expect(callAiAsk(t, { code: "budget" }, ada, "Ana Example")).toBe("Only an admin can fix it.");
    expect(callAiAsk(t, { code: "budget", people: ["bo"] }, ada, "Ana Example")).toBe("Only an admin can fix it.");
    expect(callAiAsk(t, { code: "offline" }, ada, undefined)).toBe("Only an admin can fix it.");
  });

  test("before the call, from the lists: what is known for sure, never a computer that only sleeps", () => {
    const row = (patch: object) => ({ agentId: "ada", state: "ready" as const, ...patch });
    expect(callAiBefore(ada, row({}), undefined)).toBeNull();
    expect(callAiBefore(ada, undefined, undefined)).toBeNull();
    expect(callAiBefore(ada, row({ state: "waiting", reason: "computer_away" }), undefined)).toBeNull();
    expect(callAiBefore(ada, row({ state: "no_ai", reason: "no_key" }), undefined)).toEqual({
      code: "no_ai",
      reason: "no_key",
    });
    expect(callAiBefore(lodi, row({ state: "no_ai", reason: "plan_not_shared" }), undefined)?.code).toBe("not_yours");
    const kept = { ...ada, brain: { planOwnerOnly: { ownerUserId: "ana", canOpen: false } } } as Agent;
    expect(callAiBefore(kept, row({}), undefined)?.code).toBe("not_yours");
    const out = (kind: "out_of_plan" | "out_of_budget" | "task", until: string | null = null) => ({
      presence: "out" as const,
      status: { by: "auto" as const, text: null, kind, subject: null, emoji: null, until },
    });
    expect(callAiBefore(ada, row({}), out("out_of_plan", "2030-01-02T15:00:00.000Z"))).toEqual({
      code: "limit",
      resetsAt: "2030-01-02T15:00:00.000Z",
    });
    expect(callAiBefore(ada, row({}), out("out_of_budget"))).toEqual({ code: "budget" });
    expect(callAiBefore(ada, row({}), out("task"))).toBeNull();
    expect(callAiBefore(ada, row({}), { presence: "offline", status: null })).toEqual({ code: "offline" });
  });
});
