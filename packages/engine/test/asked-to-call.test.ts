import { afterEach, expect, test } from "bun:test";
import { createFakeVoiceService } from "@agenteschat/adapters";
import { schema } from "@agenteschat/db";
import type { ModelRequest, SystemBlock } from "@agenteschat/providers";
import {
  bridgeToolsFor,
  CALL_PERSON_TOOL,
  type CallsEngine,
  createCallPersonToolSource,
  forgetVoiceConfig,
  isCore,
} from "../src";
import {
  agentSystemText,
  CALL_WHEN_ASKED_LINE,
  type ContextBlock,
  changedForSession,
  conversationText,
  sessionPartsKey,
} from "../src/context";
import {
  advance,
  CALL_QUESTION,
  type ContinuationState,
  continuationVerdict,
  decideTurnEnd,
  NOT_RUNG_TAG,
  UNCALLED_NUDGE,
  VERDICT_QUESTION,
} from "../src/continuation";
import type { Judge, JudgeRequest } from "../src/judge";
import { closeWorlds, type JudgeTable, type Script, type World, world } from "./autonomy/harness";

/** Asked for a call, an agent rings (ADR 0298): what is in front of it, what it is told, and the check after its turn. */

afterEach(async () => {
  forgetVoiceConfig();
  await closeWorlds();
});

/** Otto in a DM with Ana, in a workspace where agents may call people (`on`), Ana's app open while `online` says so. */
async function callWorld(input: { script: Script; judge?: JudgeTable; on?: boolean; online?: () => boolean }) {
  forgetVoiceConfig();
  const voice = createFakeVoiceService();
  if (input.on !== false) voice.setConfig({ calls: "on", orgs: "all", ownAiOrgs: "all", agentCallOrgs: "all" });
  voice.setAgentAnswer({ state: "joining", voice: "on" });
  let engine: CallsEngine | undefined;
  const w = await world({
    agents: ["otto"],
    dmWith: "otto",
    judge: input.judge,
    script: { otto: input.script },
    setup: { toolSources: [createCallPersonToolSource(() => engine)] },
  });
  engine = {
    db: w.db,
    pubsub: w.f.pubsub,
    voice,
    gateway: w.f.gateway,
    replyModel: async () => null,
    recapModel: async () => null,
    presence: { online: async () => (input.online?.() === false ? [] : [w.owner.id]) },
  };
  return w;
}

const ASK = "Count the vowels in 'lighthouse' and call me with the number.";
const ring = (asked: string) => ({
  calls: [
    {
      name: CALL_PERSON_TOOL,
      input: { person: "ana", reason: "The count is done", message: "There are five vowels.", asked_words: asked },
    },
  ],
});
const listedTools = (request?: ModelRequest) => (request?.tools ?? []).map((t) => t.name);
const calls = (w: World) => w.db.select().from(schema.calls);
const nudged = async (w: World) =>
  (await w.steps((await w.runs()).map((r) => r.id))).flatMap((s) => (s.data.nudged ? [s.data.nudged] : []));

test("where agents may call people, the tool is listed whole and the prompt says once that an asked call is made", async () => {
  const w = await callWorld({ script: [{ text: "Hi Ana!" }] });
  await w.say("hi");
  await w.settle();
  const request = w.f.provider.calls[0]?.request;
  expect(listedTools(request)).toContain(CALL_PERSON_TOOL);
  expect(w.prompts("otto")[0]?.split(CALL_WHEN_ASKED_LINE)).toHaveLength(2);
  // No group a judge picks: it never waits behind `find_tools`.
  expect(isCore({ name: CALL_PERSON_TOOL, scope: "" })).toBe(true);
  // A computer brain reads it with its conversation: the system text its sessions share stays the same.
  const system = (request?.system ?? []) as SystemBlock[];
  expect(conversationText(system)).toContain(CALL_WHEN_ASKED_LINE);
  expect(agentSystemText(system)).not.toContain(CALL_WHEN_ASKED_LINE);
});

test("where they may not, nothing speaks of calls: no tool, no line, no question after the turn", async () => {
  const w = await callWorld({ script: [{ text: "Five." }], judge: { owesCall: () => 1 }, on: false });
  await w.say(ASK);
  await w.settle();
  expect(listedTools(w.f.provider.calls[0]?.request)).not.toContain(CALL_PERSON_TOOL);
  expect(w.prompts("otto")[0]).not.toContain(CALL_PERSON_TOOL);
  expect(await nudged(w)).toEqual([]);
  expect((await w.posts("otto")).map((m) => m.body)).toEqual(["Five."]);
});

test("a session already going is told when the line comes, and when it goes with the tool", async () => {
  const w = await callWorld({ script: [{ text: "Hi Ana!" }] });
  await w.say("hi");
  await w.settle();
  const on = (w.f.provider.calls[0]?.request.system ?? []) as ContextBlock[];
  const off = on.filter((b) => !b.text.includes(CALL_WHEN_ASKED_LINE));
  const told = (now: ContextBlock[], before: ContextBlock[]) =>
    changedForSession(
      now,
      sessionPartsKey(before),
      before.filter((b) => b.refresh).map((b) => b.text),
    );
  expect(told(on, off)).toContain(CALL_WHEN_ASKED_LINE);
  expect(told(off, on)).toContain("### When they ask for a call\nNo longer holds here.");
  expect(told(on, on)).toBe("");
});

test("on Claude Code the tool is in hand from the first round, not behind its tool search", async () => {
  const w = await callWorld({ script: [{ text: "Hi Ana!" }] });
  await w.say("hi");
  await w.settle();
  const [run] = await w.runs("otto");
  if (!run) throw new Error("no run");
  const tools = await bridgeToolsFor(
    { db: w.db, pubsub: w.f.pubsub, tools: w.f.tools },
    { orgId: w.org.id, agentId: run.agentId, runId: run.id, machineId: crypto.randomUUID() },
  );
  expect(tools.filter((t) => t.upFront).map((t) => t.name)).toEqual([CALL_PERSON_TOOL]);
});

test("the work done and only written: the reply stays, and the same check sends the agent on to ring", async () => {
  const w = await callWorld({
    judge: { owesCall: () => 0.9 },
    script: ({ n }) => (n === 1 ? { text: "Five." } : n === 2 ? ring(ASK) : { text: "" }),
  });
  await w.say(ASK);
  await w.settle();
  expect((await calls(w)).map((c) => c.agentRing?.personId)).toEqual([w.owner.id]);
  expect((await w.posts("otto")).map((m) => m.body)).toEqual(["Five."]);
  expect(await nudged(w)).toEqual(["uncalled"]);
  const told = JSON.stringify(w.f.provider.calls[1]?.request.messages.at(-1));
  expect(told).toContain(JSON.stringify(UNCALLED_NUDGE).slice(1, -1));
  expect(told).not.toContain("already gives them what they asked");
  // One judgment for the turn that only wrote, none for the one that rang and said nothing.
  expect(w.judgedAs("follow_through")).toHaveLength(1);
  expect((await w.runs("otto")).map((r) => r.status)).toEqual(["done"]);
});

test("told once: an agent that says it can't ring is left at that", async () => {
  const w = await callWorld({
    judge: { owesCall: () => 0.9 },
    script: ({ n }) => ({ text: n === 1 ? "Five." : "I couldn't ring you, so here it is in writing." }),
  });
  await w.say(ASK);
  await w.settle();
  expect(await nudged(w)).toEqual(["uncalled"]);
  expect((await w.posts("otto")).map((m) => m.body)).toEqual([
    "Five.",
    "I couldn't ring you, so here it is in writing.",
  ]);
  expect(await calls(w)).toEqual([]);
});

test("a call that never came to a ring is still owed: the words nobody wrote are mended, and it rings", async () => {
  const w = await callWorld({
    judge: { owesCall: () => 0.9 },
    script: ({ n }) =>
      n === 1
        ? { calls: [{ name: CALL_PERSON_TOOL, input: { person: "ana", reason: "Done" } }] }
        : n === 2
          ? ring("Call me when the vowels are counted")
          : n === 3
            ? { text: "Five." }
            : n === 4
              ? ring(ASK)
              : { text: "" },
  });
  await w.say(ASK);
  await w.settle();
  expect(w.judgedAs("follow_through")[0]?.state.tried).toEqual([
    expect.stringMatching(/^\[rang nobody\] call_person.*Give `reason` and `message`/),
    expect.stringMatching(/^\[rang nobody\] call_person.*nobody was found asking for it/),
  ]);
  expect(await nudged(w)).toEqual(["uncalled"]);
  expect(await calls(w)).toHaveLength(1);
});

test("an ask an earlier turn already answered rings no phone later, over something else", async () => {
  let online = false;
  const read: Record<string, unknown>[] = [];
  const w = await callWorld({
    online: () => online,
    // Reads the ask where the question says to: in what this run was asked.
    judge: {
      owesCall: (state) => {
        read.push(state);
        return String(state.request).includes("call me") ? 0.9 : 0;
      },
    },
    script: ({ n }) => (n === 1 ? ring(ASK) : { text: n === 2 ? "I couldn't ring you. It's in our chat." : "Six." }),
  });
  await w.say(ASK);
  await w.settle();
  online = true;
  await w.say("Thanks, got it. And how many consonants?");
  await w.settle();
  // Asked of the second turn alone: refused for good (nothing of hers could ring), the first owes no call.
  expect(w.judgedAs("follow_through")).toHaveLength(2);
  expect(read.map((state) => state.request)).toEqual(["Thanks, got it. And how many consonants?"]);
  expect(read[0]?.recent).toContain(ASK);
  expect(CALL_QUESTION.instructions).toContain("`recent` counts only when `request` carries that same work on");
  expect(await nudged(w)).toEqual([]);
  expect(await calls(w)).toEqual([]);
});

test("work that ends after the turn: the run its follow-up wakes reads who asked, is told to ring, and may", async () => {
  const asked = "When the export is ready, call me.";
  const w = await callWorld({
    script: ({ n }) =>
      n === 1
        ? {
            calls: [
              {
                name: "follow_up",
                input: { minutes: 5, note: `See the export. Ana asked: "${asked}"`, about: "the export" },
              },
            ],
          }
        : n === 2
          ? { text: "It's still running. I'll call you." }
          : n === 3
            ? ring(asked)
            : { text: "" },
  });
  await w.say(asked);
  await w.settle();
  expect(await calls(w)).toEqual([]);
  await w.advance(6);
  const woken = w.f.provider.calls[2]?.request;
  expect(listedTools(woken)).toContain(CALL_PERSON_TOOL);
  expect(w.prompts("otto")[2]).toContain(CALL_WHEN_ASKED_LINE);
  expect(JSON.stringify(woken?.messages)).toContain(asked);
  const [call] = await calls(w);
  expect(call?.agentRing).toMatchObject({ personId: w.owner.id, askedBy: w.owner.id });
});

const TURN = {
  orgId: "o",
  agentId: "a",
  runId: "r",
  request: ASK,
  reply: "Five.",
  means: [],
  tried: [] as string[],
  tools: ["react", CALL_PERSON_TOOL],
  runKind: "conversation" as const,
};

test("the check asks about the call in its one judgment, only of a run that may ring and rang nobody", async () => {
  const asked: JudgeRequest[] = [];
  const saying = (choice: string, call: number): Judge => ({
    name: "fake",
    ask: async (request) => {
      asked.push(request);
      return { verdict: { choice, probabilities: { [choice]: 0.9 } }, call: { noul: call } };
    },
  });
  const read = (choice: string, call: number, more: Partial<Parameters<typeof continuationVerdict>[1]> = {}) =>
    continuationVerdict(saying(choice, call), { ...TURN, ...more });
  expect(await read("done", 0.9)).toBe("uncalled");
  expect(asked).toHaveLength(1);
  expect(asked[0]?.questions).toEqual({ verdict: VERDICT_QUESTION, call: CALL_QUESTION });
  expect(await read("untried", 0.9)).toBe("uncalled");
  expect(await read("done", 0.9, { runKind: "routine" })).toBe("uncalled");
  // Not sure enough to ring a phone; and what already sends the turn on, or holds its reply, goes first.
  expect(await read("done", 0.6)).toBe("done");
  for (const verdict of ["continue", "ask", "secret", "unbacked", "unposted"])
    expect(await read(verdict, 0.9)).toBe(verdict as "continue");

  asked.length = 0;
  await read("done", 0, { tools: ["react"] });
  await read("done", 0, { runKind: "agents_dm" });
  await read("done", 0, { tried: ["call_person(Five vowels) → Calling ana now."] });
  await read("done", 0, { tried: ["[refused by this run's policy] call_person(Five) → failed: Not allowed"] });
  await read("done", 0, { tried: ["invite_to_call(Bea) → Calling Bea now."] });
  expect(asked.map((r) => Object.keys(r.questions))).toEqual(Array(5).fill(["verdict"]));
  for (const line of [
    "search_context(call_person) → nothing",
    `${NOT_RUNG_TAG} call_person(Five) → failed: Not called`,
  ]) {
    await read("done", 0, { tried: [line] });
    expect(asked.at(-1)?.questions).toHaveProperty("call");
  }
});

test("a judge that refuses the question beside the verdict is asked the verdict alone", async () => {
  const kinds: string[][] = [];
  const judge: Judge = {
    name: "fake",
    ask: async (request) => {
      kinds.push(Object.keys(request.questions));
      if (request.questions.call) throw new Error("refused");
      return { verdict: { choice: "done", probabilities: { done: 0.9 } } };
    },
  };
  expect(await continuationVerdict(judge, TURN)).toBe("done");
  expect(kinds).toEqual([["verdict", "call"], ["verdict"]]);
});

test("an owed call: once in a run, beside a return set for the rest, never before a pick it waits for", async () => {
  const end = (state: ContinuationState, more: Partial<Parameters<typeof decideTurnEnd>[0]> = {}) =>
    decideTurnEnd({
      state,
      kind: "conversation",
      executed: 0,
      bound: null,
      quiet: false,
      decided: null,
      unanswered: false,
      unreached: "",
      judged: "Five.",
      mission: false,
      wakesLater: async () => false,
      verdict: async () => "uncalled",
      ...more,
    });
  const told = { outcome: "continue", rule: "uncalled", nudge: UNCALLED_NUDGE };
  expect(await end({ count: 0 })).toMatchObject(told);
  expect(await end({ count: 0 }, { wakesLater: async () => true })).toMatchObject(told);
  expect(await end({ count: 0 }, { waitsForChoice: true })).toMatchObject({ outcome: "waiting", rule: "choice_card" });
  const after = advance({ count: 0 }, { outcome: "continue", rule: "uncalled" }, 0);
  expect(after).toMatchObject({ count: 1, callNudged: true });
  expect(await end(after)).toMatchObject({ outcome: "done", rule: "uncalled_cap" });
  expect(await end(after, { wakesLater: async () => true })).toMatchObject({ outcome: "waiting" });
});
