import { describe, expect, test } from "bun:test";
import {
  addsAi,
  answerOnce,
  askOf,
  connectAiHref,
  connectAiNow,
  connectAiStartHref,
  endConnectAi,
  handKeyToConnectAi,
  patchConnectAi,
  startConnectAi,
  startsWith,
} from "../../src/features/ai/connect-flow";
import { firstView } from "../../src/features/ai/logic";

/**
 * "Conectar uma IA" as real navigation (ADR 0061, addendum of 2026-12-21): the one flow that adds an AI, one pushed
 * screen per page on the native stack, the system's back going one page back, what the pages share in a store that ends
 * with the flow.
 */

describe("the flow's pages are routes of their own", () => {
  test("a page's address names its flow and how deep it is", () => {
    expect(connectAiHref("connect-3", 3, { page: "plan", choice: "chatgpt" })).toBe(
      "/connect-ai/plan?s=connect-3&d=3&choice=chatgpt",
    );
    expect(connectAiHref("connect-3", 2, { page: "key" })).toBe("/connect-ai/key?s=connect-3&d=2");
    expect(connectAiHref("connect-3", 2, { page: "have" })).toBe("/connect-ai/have?s=connect-3&d=2");
  });
});

describe("what a flow was opened for", () => {
  test("its address says it, and reads back the same", () => {
    expect(connectAiStartHref()).toBe("/connect-ai");
    expect(connectAiStartHref({ agentId: "a 1", intent: "api_key", from: "" })).toBe(
      "/connect-ai?agentId=a%201&intent=api_key",
    );
    // An empty or repeated value says nothing, nor does one the flow doesn't know.
    expect(
      askOf({ agentId: "a1", intent: "api_key", provider: "openai", ready: "", from: ["m1", "m2"], x: "1" }),
    ).toEqual({ agentId: "a1", intent: "api_key", provider: "openai" });
    expect(askOf({ add: "1", spare: "1", agentId: "a1", plan: "claude" })).toEqual({
      add: "1",
      spare: "1",
      agentId: "a1",
      plan: "claude",
    });
  });

  test("an AI is added, and who uses it asked at the end, unless an agent waits for one", () => {
    // Asked for as "Adicionar IA", for an order of use, a key, an account signed in again, an agent being made.
    for (const ask of [
      { add: "1" },
      { add: "1", agentId: "a1" },
      { spare: "1" },
      { intent: "api_key", agentId: "a1" },
      { again: "l1" },
      { forNew: "1" },
    ])
      expect({ ask, adds: addsAi(ask) }).toEqual({ ask, adds: true });
    // A no-AI notice, the first run, the computer that got ready: whoever waits.
    for (const ask of [{}, { agentId: "a1" }, { agentId: "a1", plan: "claude", from: "m1" }, { ready: "1" }])
      expect({ ask, adds: addsAi(ask) }).toEqual({ ask, adds: false });
  });

  test("who starts checked at its end: nobody for a spare one, whom it was for, else the ones with no AI", () => {
    expect(startsWith({ add: "1" })).toBe("idle");
    expect(startsWith({ add: "1", agentId: "a1" })).toEqual(["a1"]);
    expect(startsWith({ add: "1", spare: "1", agentId: "a1" })).toBe("none");
    // "Mudar IA" on the agents picked in a list, whose AI wasn't there yet.
    const picked = askOf({ add: "1", ids: "a1,a2" });
    expect(connectAiStartHref(picked)).toBe("/connect-ai?add=1&ids=a1%2Ca2");
    expect(startsWith(picked)).toEqual(["a1", "a2"]);
    expect(addsAi(picked)).toBe(true);
  });

  test("it opens on the page asked for, for whoever may go there", () => {
    expect(firstView("connect", {}, true)).toEqual({ page: "home" });
    expect(firstView("connect", { plan: "gemini" }, true)).toEqual({ page: "plan", choice: "gemini" });
    // A message that asked for Claude, or ChatGPT.
    expect(firstView("connect", { intent: "claude" }, true)).toEqual({ page: "plan", choice: "claude" });
    expect(firstView("add", { intent: "chatgpt" }, false)).toEqual({ page: "plan", choice: "chatgpt" });
    expect(firstView("connect", { intent: "task" }, true)).toEqual({ page: "home" });
    expect(firstView("connect", { plan: "nonsense" }, true)).toEqual({ page: "home" });
    // A key is the workspace's: only who manages keys lands on its page.
    expect(firstView("add", { intent: "api_key" }, true)).toEqual({ page: "key" });
    expect(firstView("add", { intent: "api_key" }, false)).toEqual({ page: "home" });
    // Someone else's agent, whose plan isn't this person's to connect: the key is all they can give it.
    expect(firstView("key", {}, true)).toEqual({ page: "key" });
  });
});

describe("what the pages share", () => {
  test("a flow starts with its key's maker the one asked for, and which way it opens not decided yet", () => {
    const ask = askOf({ agentId: "a1", intent: "api_key", provider: "openai" });
    const id = startConnectAi(ask);
    expect(connectAiNow(id)).toEqual({
      ask,
      opened: null,
      login: null,
      waited: false,
      key: { provider: "openai", custom: false, text: "" },
    });
    endConnectAi(id);
  });

  test("a key the chat caught is typed on the next flow's key page, once, its maker guessed from it", () => {
    handKeyToConnectAi("sk-ant-api03-made-up");
    const id = startConnectAi({ intent: "api_key" });
    expect(connectAiNow(id)?.key).toEqual({ provider: "anthropic", custom: false, text: "sk-ant-api03-made-up" });
    const after = startConnectAi({ intent: "api_key" });
    expect(connectAiNow(after)?.key.text).toBe("");
    endConnectAi(id);
    endConnectAi(after);
  });

  test("its pages change it; once it ends, nothing is kept and nothing changes it", () => {
    const id = startConnectAi({});
    const other = startConnectAi({ provider: "custom" });
    expect(other).not.toBe(id);
    expect(connectAiNow(other)?.key.custom).toBe(true);
    patchConnectAi(id, { opened: { way: "connect", agentIds: ["a2"] } });
    patchConnectAi(id, (now) => ({ waited: true, key: { ...now.key, text: "sk-x" } }));
    expect(connectAiNow(id)).toMatchObject({
      opened: { way: "connect", agentIds: ["a2"] },
      waited: true,
      key: { text: "sk-x" },
    });
    endConnectAi(id);
    expect(connectAiNow(id)).toBeNull();
    patchConnectAi(id, { waited: true });
    expect(connectAiNow(id)).toBeNull();
    // Another flow (Connect an AI opened again from inside this one) keeps its own.
    expect(connectAiNow(other)?.key.custom).toBe(true);
    endConnectAi(other);
  });

  test("the message it was opened from is answered once, and again after a refusal", async () => {
    const asked: string[] = [];
    let refuse = true;
    const send = (id: string) => {
      asked.push(id);
      return refuse ? Promise.reject(new Error("ai.still_missing")) : Promise.resolve();
    };
    answerOnce("flow-m1", send);
    answerOnce("flow-m1", send);
    expect(asked).toEqual(["flow-m1"]);
    await new Promise((r) => setTimeout(r, 0));
    refuse = false;
    answerOnce("flow-m1", send);
    answerOnce("flow-m1", send);
    await new Promise((r) => setTimeout(r, 0));
    answerOnce("flow-m1", send);
    expect(asked).toEqual(["flow-m1", "flow-m1"]);
  });
});
