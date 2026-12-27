import { afterEach, describe, expect, test } from "bun:test";
import { typingTopic } from "@agenteschat/adapters";
import { eq, schema, sql } from "@agenteschat/db";
import { ProviderError, systemText, textOf } from "@agenteschat/providers";
import {
  ADMIN_LEAD,
  adminLeadOf,
  buildRunContext,
  createAgent,
  createJobHandlers,
  createLlmRouterStrategy,
  DEFAULT_PICKS_PER_HOUR,
  DEFAULT_ROUTER_POLICY,
  decidedByOf,
  drainOutbox,
  GO_AHEAD,
  insertMessage,
  insertMessageWithRuns,
  listMessages,
  parseRouterOutput,
  postPersonMessage,
  ROUTER_QUIET_MS,
  ROUTER_SLICE,
  RouterOutputError,
  RouterSkip,
  type RouterStrategy,
  type RoutingCandidate,
  type RoutingInput,
  type RoutingResult,
  routeMessage,
  routerPrompt,
  SPOKEN_TO,
  scoresOf,
  selectAgents,
  WHY_LEAD_CALLED,
  WHY_YOU_WERE_CALLED,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

const cand = (agentId: string): RoutingCandidate => ({ agentId, handle: agentId, name: agentId, role: "", about: "" });
const policy = { minScore: 0.5, maxAgents: 2, maxHops: 3 };
const post = (body: string, threadId?: string) =>
  postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body, threadId });

describe("selectAgents (policy)", () => {
  test("threshold, best first, at most two, candidates only", () => {
    const candidates = ["a", "b", "c", "d"].map(cand);
    const result = {
      agents: [
        { agentId: "a", score: 0.6 },
        { agentId: "b", score: 0.9 },
        { agentId: "c", score: 0.7 },
        { agentId: "d", score: 0.2 },
        { agentId: "intruder", score: 1 },
      ],
      forEveryone: 0.9,
    };
    expect(selectAgents(candidates, result, policy)).toEqual(["b", "c"]);
  });

  test("a message with one answer goes to one agent, even when several could take it", () => {
    // "quantas assinaturas tivemos hoje?" to the PM (0.8) and the researcher (0.75), 2026-10-28: both answered the same.
    const candidates = ["pm", "research"].map(cand);
    const agents = [
      { agentId: "pm", score: 0.8 },
      { agentId: "research", score: 0.75 },
    ];
    expect(selectAgents(candidates, { agents, needsAgent: 0.9, forEveryone: 0.1 }, policy)).toEqual(["pm"]);
    expect(selectAgents(candidates, { agents, needsAgent: 0.9 }, policy)).toEqual(["pm"]);
    expect(selectAgents(candidates, { agents, needsAgent: 0.9, forEveryone: 0.8 }, policy)).toEqual(["pm", "research"]);
  });

  test("the right hand answers a message for every agent only when it fits best", () => {
    const candidates = [cand("dev"), { ...cand("lodi"), rightHand: true }];
    const result = (dev: number, lodi: number) => ({
      agents: [
        { agentId: "dev", score: dev },
        { agentId: "lodi", score: lodi },
      ],
      needsAgent: 0.9,
      forEveryone: 0.9,
    });
    expect(selectAgents(candidates, result(0.9, 0.7), policy)).toEqual(["dev"]);
    expect(selectAgents(candidates, result(0.7, 0.9), policy)).toEqual(["lodi", "dev"]);
  });

  test("a low need-any-agent score means nobody", () => {
    expect(selectAgents([cand("a")], { agents: [{ agentId: "a", score: 0.9 }], needsAgent: 0.1 }, policy)).toEqual([]);
  });

  test("a clear pick answers even when the need-any-agent score disagrees", () => {
    // "theo, tell everyone our best TikTok campaign": Theo 1.0, needs_agent 0.22 (2026-10-17).
    const result = {
      agents: [
        { agentId: "theo", score: 1 },
        { agentId: "iris", score: 0.025 },
      ],
      needsAgent: 0.22,
    };
    expect(selectAgents([cand("theo"), cand("iris")], result, policy)).toEqual([]);
    expect(selectAgents([cand("theo"), cand("iris")], result, { ...policy, clearPickScore: 0.8 })).toEqual(["theo"]);
    expect(
      selectAgents(
        [cand("theo"), cand("iris")],
        { ...result, agents: [{ agentId: "theo", score: 0.7 }] },
        { ...policy, clearPickScore: 0.8 },
      ),
    ).toEqual([]);
  });

  test("a message to the room may wake up to four agents by default", () => {
    const candidates = ["a", "b", "c", "d", "e"].map(cand);
    const result = {
      agents: candidates.map((c) => ({ agentId: c.agentId, score: 0.9 })),
      needsAgent: 0.9,
      forEveryone: 0.9,
    };
    expect(selectAgents(candidates, result, { ...DEFAULT_ROUTER_POLICY, maxHops: 3 })).toHaveLength(4);
  });

  test("an admin's lead: the top agent over the floor and twice the next", () => {
    const candidates = ["a", "b", "c"].map(cand);
    const of = (a: number, b: number) =>
      adminLeadOf(
        candidates,
        {
          agents: [
            { agentId: "a", score: a },
            { agentId: "b", score: b },
          ],
        },
        DEFAULT_ROUTER_POLICY,
      );
    expect(of(0.45, 0.18)).toBe("a");
    expect(of(0.4, 0)).toBe("a");
    expect(of(0.45, 0.3)).toBeNull();
    expect(of(0.3, 0.05)).toBeNull();
    expect(
      adminLeadOf(candidates, { agents: [{ agentId: "intruder", score: 0.9 }] }, DEFAULT_ROUTER_POLICY),
    ).toBeNull();
  });
});

describe("parseRouterOutput", () => {
  test("keeps well-formed scores; an answer that isn't JSON is a failure, so the next step decides", () => {
    expect(
      parseRouterOutput('{"needs_agent":0.8,"scores":[{"handle":"dev","score":0.9},{"x":1}],"reason":"r"}'),
    ).toEqual({
      needs_agent: 0.8,
      for_everyone: 0,
      already_answered: 0,
      scores: [{ handle: "dev", score: 0.9 }],
      reason: "r",
    });
    expect(parseRouterOutput('```json\n{"needs_agent":0}\n```').needs_agent).toBe(0);
    expect(() => parseRouterOutput("not json")).toThrow(RouterOutputError);
    expect(() => parseRouterOutput("[1]")).toThrow(RouterOutputError);
  });
});

describe("routerPrompt", () => {
  test("names a message to the room in both languages, and asks whether each agent has its own answer", () => {
    const { system, schema: answer } = routerPrompt({
      orgId: "o",
      channel: { id: "c", name: "geral", topic: "" },
      message: { id: "m", author: "ana", body: "e agora, vocês dois?" },
      thread: [],
      candidates: [cand("dev"), cand("qa")],
    });
    const room = system.split("\n").find((line) => line.includes("the whole room"));
    for (const phrase of ["everyone", "all of you", "gente", "vocês", "agentes"]) expect(room).toContain(`"${phrase}"`);
    expect(room).toContain("score every agent high");
    expect(system).toContain("And `for_everyone`:");
    expect(answer.required).toContain("for_everyone");
  });

  test("marks who each message names, what it decides on, and a person alone with its agent", () => {
    const { prompt } = routerPrompt({
      orgId: "o",
      channel: { id: "c", name: "geral", topic: "" },
      message: { id: "m", author: "Ana", body: "boa tarde walter\ncomo esta hoje", names: ["Walter"] },
      thread: [{ author: "@ada", body: "Campanha publicada." }],
      candidates: [cand("ada")],
      aloneWith: "ada",
    });
    expect(prompt).toContain("<history>\n[@ada]: Campanha publicada.\n</history>");
    expect(prompt).toContain("<message>\n[Ana, names Walter]: boa tarde walter\ncomo esta hoje\n</message>");
    expect(prompt).toContain("This person is the only one here with @ada");
  });
});

describe("who a message speaks to, for the small model", () => {
  test("it says first which agent the message speaks to, under the rule every step reads", () => {
    const { system, schema: answer } = routerPrompt({
      orgId: "o",
      channel: { id: "c", name: "geral", topic: "" },
      message: { id: "m", author: "ana", body: "ada pergunta pro theo meu email" },
      thread: [],
      candidates: [cand("ada"), cand("theo")],
    });
    expect(system).toContain(`- ${SPOKEN_TO}`);
    expect(system).toContain(`- ${GO_AHEAD}`);
    expect(system).toContain("First give `addressee`");
    expect(Object.keys(answer.properties)[0]).toBe("addressee");
    expect(answer.properties.addressee).toEqual({ type: "string", enum: ["ada", "theo", "none"] });
    expect(answer.required).toContain("addressee");
  });

  test("like Jev, it counts only for a person's message among two or more agents", () => {
    const answer = {
      addressee: "theo",
      needs_agent: 0.85,
      for_everyone: 0,
      already_answered: 0,
      scores: [{ handle: "theo", score: 0.4 }],
      reason: "",
    };
    const kept = { agents: [{ agentId: "theo", score: 0.4 }], needsAgent: 0.85, forEveryone: 0, alreadyAnswered: 0 };
    expect(scoresOf({ candidates: [cand("ada"), cand("theo")] }, answer)).toMatchObject({
      addressee: "theo",
      agents: [{ agentId: "theo", score: 0.85 }],
    });
    // An agent's message: another agent comes in only past its own bar (ADR 0034).
    expect(scoresOf({ candidates: [cand("ada"), cand("theo")], authorUserId: null }, answer)).toEqual(kept);
    // The only agent of a room: nobody to tell it from, and it keeps its `pass`.
    expect(scoresOf({ candidates: [cand("theo")] }, answer)).toEqual(kept);
  });

  test("its `addressee` decides between the agents a message names; `none` leaves the scores as they are", async () => {
    let addressee = "ada";
    f = await setup({
      reply: (req) =>
        req.outputSchema
          ? {
              chunks: [
                JSON.stringify({
                  addressee,
                  needs_agent: 0.8,
                  for_everyone: 0,
                  scores: [
                    { handle: "theo", score: 0.9 },
                    { handle: "ada", score: 0.4 },
                  ],
                  reason: "email",
                }),
              ],
            }
          : { chunks: ["ok"] },
    });
    const make = async (name: string) => {
      const a = await createAgent(
        f.db,
        f.owner.id,
        f.org.id,
        { name, handle: name.toLowerCase(), audienceMode: "everyone" },
        { model: "claude-sonnet-5-5" },
      );
      await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId: a.id });
      return a;
    };
    const ada = await make("Ada");
    const theo = await make("Theo");
    const strategy = createLlmRouterStrategy({ gateway: f.gateway, resolveModel: async () => "claude-haiku-5-5" });
    const route = async (body: string) => {
      const m = await insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        author: { type: "person", userId: f.owner.id },
        body,
      });
      const routed = await routeMessage({ db: f.db, strategy, policy }, { orgId: f.org.id, messageId: m.id });
      const [decision] = await f.db
        .select()
        .from(schema.routingDecisions)
        .where(eq(schema.routingDecisions.messageId, m.id));
      return { routed, decision };
    };
    const toAda = await route("ada pergunta pro theo ai qual meu email mais recente pls");
    expect(toAda.routed.selected).toEqual([ada.id]);
    // Theo only named: nothing. Ada spoken to: as far as an agent is needed, and addressed.
    expect(toAda.decision?.candidates).toContainEqual({ agentId: theo.id, score: 0 });
    expect(toAda.decision?.candidates).toContainEqual({ agentId: ada.id, score: 0.8 });
    expect(toAda.decision?.reason).toBe("follow-up; model: email");
    addressee = "none";
    expect((await route("alguém sabe qual meu email mais recente?")).routed.selected).toEqual([theo.id]);
  });
});

/** A strategy that returns fixed scores by handle and records what it saw. */
function fixedStrategy(scores: Record<string, number>, forEveryone?: number) {
  const seen: RoutingCandidate[][] = [];
  const strategy: RouterStrategy = {
    name: "fixed",
    async decide(input) {
      seen.push(input.candidates);
      return {
        agents: input.candidates.map((c) => ({ agentId: c.agentId, score: scores[c.handle] ?? 0 })),
        ...(forEveryone === undefined ? {} : { forEveryone }),
        reason: "test",
      };
    },
  };
  return { strategy, seen };
}

describe("routeMessage", () => {
  test("a note in the chat of a call its author is in reaches no agent; asking or naming one still does", async () => {
    f = await setup();
    const { strategy } = fixedStrategy({ [f.agent.handle]: 1 });
    const route = async (body: string) =>
      routeMessage({ db: f.db, strategy, policy }, { orgId: f.org.id, messageId: (await post(body)).id });
    const [call] = await f.db.insert(schema.calls).values({ orgId: f.org.id, channelId: f.general.id }).returning();
    if (!call) throw new Error("no call");
    await f.db
      .insert(schema.callParticipants)
      .values({ orgId: f.org.id, callId: call.id, kind: "person", userId: f.owner.id, state: "in" });
    expect((await route("the new logo looks great on the pricing page")).skipped).toBe("call_note");
    expect((await route("is the export done?")).skipped).not.toBe("call_note");
    expect((await route(`${f.agent.name}, the export is done`)).skipped).not.toBe("call_note");
    // Out of the call, a note is routed as any message.
    await f.db
      .update(schema.callParticipants)
      .set({ state: "left" })
      .where(eq(schema.callParticipants.callId, call.id));
    expect((await route("the new logo looks great on the blog too")).skipped).not.toBe("call_note");
  });

  test("each candidate's `can` names the connections it may use (a question about Sentry goes to who has it)", async () => {
    f = await setup();
    const make = (handle: string) =>
      createAgent(
        f.db,
        f.owner.id,
        f.org.id,
        { name: handle, handle, audienceMode: "everyone" },
        { model: "claude-sonnet-5-5" },
      );
    const atlas = await make("atlas");
    const ada = await make("ada");
    for (const a of [atlas, ada])
      await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId: a.id });
    const [sentry] = await f.db
      .insert(schema.connectorConnections)
      .values({
        orgId: f.org.id,
        connector: "sentry",
        label: "Sentry",
        toolPrefix: "sentry",
        serverUrl: "https://mcp.sentry.dev",
        authType: "none",
      })
      .returning();
    await f.db.insert(schema.agentScopes).values([
      { orgId: f.org.id, agentId: atlas.id, connectionId: sentry?.id, scope: "connector:*" },
      { orgId: f.org.id, agentId: ada.id, connectionId: sentry?.id, scope: "deny:sentry_list_issues" },
    ]);
    const { strategy, seen } = fixedStrategy({});
    const message = await post("nenhum erro novo no sentry gente?");
    await routeMessage({ db: f.db, strategy, policy }, { orgId: f.org.id, messageId: message.id });
    const can = Object.fromEntries((seen[0] ?? []).map((c) => [c.handle, c.can]));
    expect(can.atlas).toContain("Sentry");
    expect(can.ada).not.toContain("Sentry");
  });

  test("candidates are filtered by code: channel members, active, auto-reply on", async () => {
    f = await setup();
    const make = (handle: string) =>
      createAgent(
        f.db,
        f.owner.id,
        f.org.id,
        { name: handle, handle, audienceMode: "everyone" },
        { model: "claude-sonnet-5-5" },
      );
    const qa = await make("qa");
    const ops = await make("ops");
    await make("outsider"); // not in #general
    const archived = await make("old");
    for (const a of [qa, ops, archived])
      await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId: a.id });
    await f.db.update(schema.channelMembers).set({ autoReply: false }).where(eq(schema.channelMembers.agentId, ops.id));
    await f.db.update(schema.agents).set({ archivedAt: new Date() }).where(eq(schema.agents.id, archived.id));

    // Heard as for every agent: both answer.
    const { strategy, seen } = fixedStrategy({ qa: 0.95, dev: 0.7, outsider: 1 }, 0.9);
    const message = await post("the build is red again");
    const result = await routeMessage({ db: f.db, strategy, policy }, { orgId: f.org.id, messageId: message.id });
    expect(seen[0]?.map((c) => c.handle).sort()).toEqual(["dev", "qa"]);
    expect(result.runs.map((r) => [r.agentId, r.trigger, r.hop])).toEqual([
      [qa.id, "router", 1],
      [f.agent.id, "router", 1],
    ]);

    const [decision] = await f.db.select().from(schema.routingDecisions);
    expect(decision).toMatchObject({ strategy: "fixed", messageId: message.id, selectedAgentIds: [qa.id, f.agent.id] });
    expect(decision?.candidates.sort((a, b) => b.score - a.score)).toEqual([
      { agentId: qa.id, score: 0.95 },
      { agentId: f.agent.id, score: 0.7 },
    ]);

    // Each picked agent knows who else answers, so it speaks only for itself.
    const devRun = result.runs.find((r) => r.agentId === f.agent.id);
    if (!devRun) throw new Error("no run");
    const devPrompt = systemText((await buildRunContext(f.db, devRun, f.agent, { maxMessages: 10 })).system);
    expect(devPrompt).toContain("@qa also got this message and is answering right now");
    expect(devPrompt).not.toContain("@ops also got");

    // One decision per message: a redelivered job does nothing.
    expect(
      (await routeMessage({ db: f.db, strategy, policy }, { orgId: f.org.id, messageId: message.id })).skipped,
    ).toBe("already_routed");
    expect(seen).toHaveLength(1);
  });

  test("an agent's message brings in one more agent only on a clear pick, never itself, never from an answer to an answer", async () => {
    f = await setup();
    const make = async (handle: string) => {
      const a = await createAgent(
        f.db,
        f.owner.id,
        f.org.id,
        { name: handle, handle, audienceMode: "everyone" },
        { model: "claude-sonnet-5-5" },
      );
      await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId: a.id });
      return a;
    };
    const infra = await make("infra");
    await make("qa");
    const question = await post("why is staging slow?");
    const byDev = (body: string, hop: number) =>
      insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        threadId: question.id,
        author: { type: "agent", agentId: f.agent.id, runId: null, hop, stretchId: null },
        body,
      });

    const { strategy, seen } = fixedStrategy({ dev: 1, infra: 0.9, qa: 0.85 });
    const answer = await byDev("Looks like the database; infra would know.", 1);
    const result = await routeMessage({ db: f.db, strategy, policy }, { orgId: f.org.id, messageId: answer.id });
    expect(seen[0]?.map((c) => c.handle).sort()).toEqual(["infra", "qa"]);
    expect(result.runs.map((r) => [r.agentId, r.hop])).toEqual([[infra.id, 2]]);

    const lukewarm = fixedStrategy({ infra: 0.7, qa: 0.6 });
    const second = await byDev("Also the cache was cold, did anyone warm it?", 1);
    expect(
      (await routeMessage({ db: f.db, strategy: lukewarm.strategy, policy }, { orgId: f.org.id, messageId: second.id }))
        .selected,
    ).toEqual([]);

    // Naming nobody and asking nothing, it brings nobody in, and the step isn't asked.
    const plain = await byDev("Also the cache was cold.", 1);
    expect(
      (await routeMessage({ db: f.db, strategy: lukewarm.strategy, policy }, { orgId: f.org.id, messageId: plain.id }))
        .skipped,
    ).toBe("asks_nobody");
    expect(lukewarm.seen).toHaveLength(1);

    const deep = await byDev("answer to an answer", 2);
    expect((await routeMessage({ db: f.db, strategy, policy }, { orgId: f.org.id, messageId: deep.id })).skipped).toBe(
      "hop_limit",
    );
  });

  test("asking the agent you talk to about what it already said still gets its answer; another agent stays quiet", async () => {
    f = await setup();
    const ops = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "ops", handle: "ops", audienceMode: "everyone" },
      { model: "claude-sonnet-5-5" },
    );
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId: ops.id });
    await post("our timezone is Sao Paulo, note it");
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
      body: "Noted. I also moved the hourly reviews routine to Sao Paulo time.",
    });
    const answered = (scores: Record<string, number>): RouterStrategy => ({
      name: "fixed",
      async decide(input) {
        return {
          agents: input.candidates.map((c) => ({ agentId: c.agentId, score: scores[c.handle] ?? 0 })),
          needsAgent: 0.94,
          alreadyAnswered: 0.9,
        };
      },
    });
    // Longer than a short follow-up, about something the agent already said: it answers anyway.
    const again = await post("and what is the interval of that review routine of yours again?");
    const toDev = await routeMessage(
      { db: f.db, strategy: answered({ [f.agent.handle]: 1, ops: 0.05 }), policy },
      { orgId: f.org.id, messageId: again.id },
    );
    expect(toDev.selected).toEqual([f.agent.id]);
    // The router would bring in someone else for an answer already given: nobody.
    const other = await post("who handles the review routine and how often does it run?");
    const toOps = await routeMessage(
      { db: f.db, strategy: answered({ [f.agent.handle]: 0.1, ops: 0.9 }), policy },
      { orgId: f.org.id, messageId: other.id },
    );
    expect(toOps.selected).toEqual([]);
  });

  for (const status of ["no progress", "progress", "a no-reply receipt"]) {
    test(`an answer in another thread can't suppress a new request with ${status} in the main timeline`, async () => {
      f = await setup();
      const ops = await createAgent(
        f.db,
        f.owner.id,
        f.org.id,
        { name: "ops", handle: "ops", audienceMode: "everyone" },
        { model: "claude-sonnet-5-5" },
      );
      await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId: ops.id });
      const root = await post("what time do the reviews run?");
      if (status !== "no progress")
        await insertMessage(f.db, {
          orgId: f.org.id,
          channelId: f.general.id,
          author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
          body: status === "progress" ? "I'm checking the schedule." : "The AI ended its turn without writing a reply.",
          meta: status === "progress" ? { sayNow: { runId: Bun.randomUUIDv7() } } : { bodyCode: "no_reply" },
        });
      const hidden = await insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        threadId: root.id,
        author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
        body: "The reviews run hourly.",
      });
      const inputs: RoutingInput[] = [];
      const strategy: RouterStrategy = {
        name: "fixed",
        async decide(input) {
          inputs.push(input);
          return { agents: [{ agentId: ops.id, score: 1 }], needsAgent: 1, alreadyAnswered: 1 };
        },
      };
      const again = await post("Can someone check the schedule and tell me the exact interval of these reviews?");
      const result = await routeMessage(
        { db: f.db, strategy, policy, quietMs: 0 },
        { orgId: f.org.id, messageId: again.id },
      );
      expect(result.selected).toEqual([ops.id]);
      if (status === "no progress") expect(inputs[0]?.continuityHandle).toBeNull();
      expect(inputs[0]?.thread.map((line) => line.body)).not.toContain(hidden.body);
    });
  }

  test("quoting a thread reply keeps the agent and the quoted words in the main timeline", async () => {
    f = await setup();
    const ops = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "ops", handle: "ops", audienceMode: "everyone" },
      { model: "claude-sonnet-5-5" },
    );
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId: ops.id });
    const question = await post("clone the repo and look at the error");
    const answer = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: question.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
      body: "I couldn't read the code: the clone of the repo hung.",
    });
    const inputs: { body: string; thread: string[] }[] = [];
    const strategy: RouterStrategy = {
      name: "fixed",
      async decide(input) {
        inputs.push({ body: input.message.body, thread: input.thread.map((m) => m.body) });
        // The router alone would pick ops (it talks about infrastructure).
        return { agents: input.candidates.map((c) => ({ agentId: c.agentId, score: c.handle === "ops" ? 0.9 : 0.2 })) };
      },
    };
    const why = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "why did the clone of the repo hang? was it a timeout, permissions or the network?",
      replyTo: answer.id,
    });
    const result = await routeMessage({ db: f.db, strategy, policy }, { orgId: f.org.id, messageId: why.id });
    expect(result.selected).toEqual([f.agent.id]);
    expect(inputs[0]?.thread).not.toContain(answer.body);
    expect(inputs[0]?.body).toContain(answer.body);
    expect(inputs[0]?.body).toStartWith("(replying to Dev:");
  });

  test("a reply under an agent's message goes to that agent, long after it, with the message in view", async () => {
    f = await setup();
    const report = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
      body: "A new loved review came in right after a subscription; that prompt was the one we decided to remove.",
      createdAt: new Date(Date.now() - 2 * 60 * 60_000),
    });
    const threads: string[][] = [];
    const strategy: RouterStrategy = {
      name: "fixed",
      async decide(input) {
        threads.push(input.thread.map((m) => m.body));
        // Without the report in view, a plain statement reads as for nobody.
        return { agents: input.candidates.map((c) => ({ agentId: c.agentId, score: 0.1 })), needsAgent: 0.1 };
      },
    };
    const reply = await post("we haven't shipped that removal yet, I'm still thinking it over", report.id);
    const result = await routeMessage({ db: f.db, strategy, policy }, { orgId: f.org.id, messageId: reply.id });
    expect(result.selected).toEqual([f.agent.id]);
    expect(threads[0]?.[0]).toBe(report.body);
  });

  /** Dev and Ops in #general with Ana and Bia; by default the step hears a short yes as an ok, for nobody. */
  async function room(heard: Partial<RoutingResult> = {}) {
    f = await setup();
    const ops = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "ops", handle: "ops", audienceMode: "everyone" },
      { model: "claude-sonnet-5-5" },
    );
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    // A handle, so "@bia" mentions her.
    await f.db
      .update(schema.organizationMembers)
      .set({ handle: "bia" })
      .where(eq(schema.organizationMembers.userId, bia.id));
    await f.db.insert(schema.channelMembers).values([
      { orgId: f.org.id, channelId: f.general.id, agentId: ops.id },
      { orgId: f.org.id, channelId: f.general.id, userId: bia.id },
    ]);
    const [me] = await f.db
      .select({ handle: schema.organizationMembers.handle })
      .from(schema.organizationMembers)
      .where(eq(schema.organizationMembers.userId, f.owner.id));
    const strategy: RouterStrategy = {
      name: "fixed",
      decide: async (input) => ({
        agents: input.candidates.map((c) => ({ agentId: c.agentId, score: c.agentId === f.agent.id ? 0.4 : 0.1 })),
        needsAgent: 0.2,
        ...heard,
      }),
    };
    /** Dev's message `minutesAgo`, top level or in a thread. */
    const says = (body: string, minutesAgo: number, threadId?: string) =>
      insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        threadId: threadId ?? null,
        author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
        body,
        createdAt: new Date(Date.now() - minutesAgo * 60_000),
      });
    const ask = (minutesAgo: number, threadId?: string) =>
      says(`The release notes are ready. Can I send them to the customers list, @${me?.handle}?`, minutesAgo, threadId);
    const decide = (messageId: string) => routeMessage({ db: f.db, strategy, policy }, { orgId: f.org.id, messageId });
    const route = async (messageId: string) => (await decide(messageId)).selected;
    return { bia, ask, says, decide, route };
  }

  describe("a person's answer to an agent's question to them", () => {
    test("goes to that agent, however low it scores, 20 minutes later", async () => {
      const { ask, route } = await room();
      const question = await ask(20);
      expect(question.mentionedUserIds).toEqual([f.owner.id]);
      const yes = await post("pode sim");
      expect(await route(yes.id)).toEqual([f.agent.id]);
      const [decision] = await f.db
        .select()
        .from(schema.routingDecisions)
        .where(eq(schema.routingDecisions.messageId, yes.id));
      // Addressed: the run it starts answers (reply-policy.ts), it can't pass on the yes.
      expect(decision?.reason).toStartWith("follow-up");
    });

    test("in a thread, the answer under the agent's question goes to it too", async () => {
      const { ask, route } = await room();
      const root = await insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        author: { type: "person", userId: f.owner.id },
        body: "look at the release",
        createdAt: new Date(Date.now() - 25 * 60_000),
      });
      await ask(20, root.id);
      const yes = await post("pode sim", root.id);
      expect(await route(yes.id)).toEqual([f.agent.id]);
    });

    test("a question that names nobody, on the run this person started, goes to that agent 50 minutes later", async () => {
      const { route } = await room();
      const request = await insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        author: { type: "person", userId: f.owner.id },
        body: "@dev draft the ticket for the login bug",
        createdAt: new Date(Date.now() - 52 * 60_000),
      });
      const [run] = await f.db
        .insert(schema.agentRuns)
        .values({
          orgId: f.org.id,
          agentId: f.agent.id,
          channelId: f.general.id,
          threadRootId: request.id,
          triggerMessageId: request.id,
          trigger: "mention",
          hop: 1,
        })
        .returning();
      const question = await insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        author: { type: "agent", agentId: f.agent.id, runId: run?.id ?? null, hop: 1, stretchId: null },
        body: "The ticket draft is ready. Can I file it?",
        createdAt: new Date(Date.now() - 50 * 60_000),
      });
      expect(question.mentionedUserIds).toEqual([]);
      expect(await route((await post("pode")).id)).toEqual([f.agent.id]);
    });

    test("not once someone else spoke since", async () => {
      const { bia, ask, route } = await room();
      await ask(20);
      await postPersonMessage({ db: f.db, pubsub: f.pubsub }, bia.id, f.org.id, f.general.id, { body: "almoço?" });
      expect(await route((await post("pode sim")).id)).toEqual([]);
    });

    test("a quote of the agent's message is still for it right after someone else spoke", async () => {
      const { bia, ask, route } = await room();
      const question = await ask(3);
      await postPersonMessage({ db: f.db, pubsub: f.pubsub }, bia.id, f.org.id, f.general.id, { body: "almoço?" });
      const quote = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
        body: "pode sim",
        replyTo: question.id,
      });
      expect(await route(quote.id)).toEqual([f.agent.id]);
    });

    test("not hours later", async () => {
      const { ask, route } = await room();
      await ask(3 * 60);
      expect(await route((await post("pode sim")).id)).toEqual([]);
    });

    test("an answer that also names someone with @ still reaches the agent; only the @ alone is for that person", async () => {
      const { ask, route } = await room();
      await ask(20);
      expect(await route((await post("pode sim, @bia confere depois")).id)).toEqual([f.agent.id]);
      expect(await route((await post("@bia")).id)).toEqual([]);
    });

    test("an answer that also asks someone, asks the agent back or has a ? only in a link still reaches the agent", async () => {
      const { ask, route } = await room();
      await ask(15);
      for (const body of [
        "pode sim! @bia, você confere depois?",
        "yes, send it. cc @bia ok?",
        "pode sim, @bia veja https://example.com/notes?v=2",
        "which list do you mean? @bia has two",
        "can you check with @bia first?",
      ])
        expect(await route((await post(body)).id), body).toEqual([f.agent.id]);
    });

    test("an answer that names the agent, then a quick question to someone with @: decided together, it is the agent's", async () => {
      const { ask, decide } = await room();
      await ask(15);
      await post("sim Dev, pode mandar");
      const then = await post("@bia você confere depois?");
      const routed = await routeMessage(
        {
          db: f.db,
          strategy: {
            name: "fixed",
            decide: async (input) => ({
              agents: input.candidates.map((c) => ({ agentId: c.agentId, score: 0.2 })),
              needsAgent: 0.2,
            }),
          },
          policy,
          quietMs: 60_000,
        },
        { orgId: f.org.id, messageId: then.id },
      );
      expect(routed.selected).toEqual([f.agent.id]);
      // Alone, the same question is Bia's.
      expect((await decide((await post("@bia você confere os números antes?")).id)).selected).toEqual([]);
    });

    test("a question put to someone with @ passes the agent's question on to them: no agent answers it", async () => {
      const { ask, decide } = await room();
      await ask(15);
      const handedOn = await decide((await post("could you double-check the figures first? @bia")).id);
      expect(handedOn.selected).toEqual([]);
      expect(await f.db.select().from(schema.agentRuns)).toEqual([]);
      const [decision] = await f.db.select().from(schema.routingDecisions);
      expect(decision?.reason).toBe("for people");
    });
  });

  describe("a message that @mentions a person and names an agent", () => {
    /** The step as it hears the message: Dev's score, the need, and whether it speaks to Dev. */
    const heard = (dev: number, needsAgent: number, toDev: boolean): RouterStrategy => ({
      name: "fixed",
      decide: async (input) => ({
        agents: input.candidates.map((c) => ({ agentId: c.agentId, score: c.agentId === f.agent.id ? dev : 0.1 })),
        needsAgent,
        ...(toDev ? { addressee: f.agent.id } : {}),
      }),
    });
    const routeWith = async (strategy: RouterStrategy, body: string) =>
      (await routeMessage({ db: f.db, strategy, policy }, { orgId: f.org.id, messageId: (await post(body)).id }))
        .selected;

    test("work handed to the agent by name, without @, while a person is told to review later: the agent acts", async () => {
      await room();
      expect(await routeWith(heard(0.9, 0.8, true), "dev, roda a migração hoje à noite. @bia, revisa amanhã")).toEqual([
        f.agent.id,
      ]);
    });

    test("a step that fails still keeps the agent the message hands work to (R5)", async () => {
      await room();
      const broken: RouterStrategy = {
        name: "broken",
        decide: async () => {
          throw new Error("step unavailable");
        },
      };
      expect(await routeWith(broken, "dev, roda a migração hoje à noite. @bia, revisa amanhã")).toEqual([f.agent.id]);
    });

    test("work handed to the agent in a quick message of its own, then a person @mentioned: the agent acts", async () => {
      await room();
      await post("dev, roda a migração hoje à noite");
      const then = await post("@bia, revisa amanhã");
      const routed = await routeMessage(
        { db: f.db, strategy: heard(0.9, 0.8, true), policy, quietMs: 60_000 },
        { orgId: f.org.id, messageId: then.id },
      );
      expect(routed.selected).toEqual([f.agent.id]);
    });

    test("a mention followed by a long run of spaces is read in linear time", async () => {
      const { ask, decide } = await room();
      await ask(15);
      const started = performance.now();
      await decide((await post(`@bia${" ".repeat(99_000)}!x`)).id);
      // The pattern that matched mentions and question together took tens of seconds here.
      expect(performance.now() - started).toBeLessThan(3_000);
    });

    test("in a channel of one agent, which the step isn't asked about, the agent's own score decides", async () => {
      f = await setup();
      const bia = await addMember(f.db, f.org.id, "member", "bia");
      await f.db
        .update(schema.organizationMembers)
        .set({ handle: "bia" })
        .where(eq(schema.organizationMembers.userId, bia.id));
      await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, userId: bia.id });
      expect(await routeWith(heard(0.9, 0.8, false), "dev, start on the migration now. @bia review it after")).toEqual([
        f.agent.id,
      ]);
      expect(
        await routeWith(heard(0.3, 0.6, false), "dev did the migration yesterday, @bia what do you think?"),
      ).toEqual([]);
    });

    test("a question for the person @mentioned alone gets no agent, however much the step wants one", async () => {
      await room();
      expect(await routeWith(heard(0.9, 0.9, true), "@bia você consegue revisar o contrato hoje?")).toEqual([]);
      const [decision] = await f.db.select().from(schema.routingDecisions);
      expect(decision?.reason).toStartWith("for people");
    });

    test("a person and the agent both @mentioned: the agent's mention wakes it, the router stays out", async () => {
      await room();
      const both = await post("@dev roda a migração hoje à noite. @bia, revisa amanhã");
      expect(
        (
          await routeMessage(
            { db: f.db, strategy: heard(0.1, 0.1, false), policy },
            { orgId: f.org.id, messageId: both.id },
          )
        ).skipped,
      ).toBe("has_mentions");
      const runs = await f.db.select().from(schema.agentRuns);
      expect(runs.map((r) => [r.agentId, r.trigger])).toEqual([[f.agent.id, "mention"]]);
    });

    test("an agent only talked about, right after it spoke, while the person is asked: no agent", async () => {
      const { says } = await room();
      await says("Migration done: 4 tables moved, no errors.", 2);
      // Over the bar of the agent that just spoke, yet not spoken to.
      expect(await routeWith(heard(0.6, 0.6, false), "o dev fez isso ontem, @bia o que acha?")).toEqual([]);
      const [decision] = await f.db.select().from(schema.routingDecisions);
      expect(decision?.reason).toStartWith("for people");
    });
  });

  describe("a rule never answers for the step", () => {
    test("a message that only @mentions a person is for them, though the agent spoke last in its thread", async () => {
      const { says, route } = await room({ needsAgent: 0.07 });
      const report = await says("Deploy done: 12 services up, no errors since.", 5);
      expect(await route((await post("@bia", report.id)).id)).toEqual([]);
      const [decision] = await f.db.select().from(schema.routingDecisions);
      expect(decision?.reason).toBe("for people");
    });

    test("a thread reply the step needs no agent for gets nobody; one it hears as a question to the agent still does", async () => {
      const { says, route } = await room({ needsAgent: 0.05, social: { react: false, emoji: "" } });
      const report = await says("Deploy done: 12 services up, no errors since.", 5);
      expect(await route((await post("vou almoçar agora, volto em uma hora", report.id)).id)).toEqual([]);
      const asked = await says("Deploy done. Want me to watch the error rate tonight?", 4);
      expect(await route((await post("vou almoçar agora, volto em uma hora", asked.id)).id)).toEqual([f.agent.id]);
    });

    test("an ok or an 'I'll wait' to the agent's update gets its reaction, not a run; after its question, an answer", async () => {
      const { says, decide } = await room({ needsAgent: 0.1, social: { react: true, emoji: "👍" } });
      const update = await says("The migration is still running; I'll post the totals when it ends.", 5);
      const waits = await decide((await post("beleza, aguardo", update.id)).id);
      expect(waits.selected).toEqual([]);
      expect(waits.reacted).toEqual({ agentId: f.agent.id, reaction: "+1" });
      expect(await f.db.select().from(schema.agentRuns)).toEqual([]);
      const question = await says("The migration is still running. Should I post the totals here?", 4);
      expect((await decide((await post("ok", question.id)).id)).selected).toEqual([f.agent.id]);
    });
  });

  test("no candidates: no strategy call", async () => {
    f = await setup();
    await f.db
      .update(schema.channelMembers)
      .set({ autoReply: false })
      .where(eq(schema.channelMembers.agentId, f.agent.id));
    const { strategy, seen } = fixedStrategy({});
    const message = await post("hi");
    expect(
      (await routeMessage({ db: f.db, strategy, policy }, { orgId: f.org.id, messageId: message.id })).skipped,
    ).toBe("no_candidates");
    expect(seen).toHaveLength(0);
  });

  test("the right hand answers a channel's message when it fits best, never as a rule's pick nor where no agent is", async () => {
    f = await setup({ rightHand: true });
    const [lodi] = await f.db.select().from(schema.agents).where(eq(schema.agents.builtin, "right_hand"));
    if (!lodi) throw new Error("no right hand");
    const route = async (strategy: RouterStrategy, body: string) =>
      routeMessage({ db: f.db, strategy, policy }, { orgId: f.org.id, messageId: (await post(body)).id });
    const decisionOf = async (messageId: string) =>
      (await f.db.select().from(schema.routingDecisions)).find((d) => d.messageId === messageId);

    // It fits best: it answers, as any agent the router picks.
    const fits = fixedStrategy({ lodi: 0.9, dev: 0.3 });
    const setUp = await route(fits.strategy, "how do I add a teammate here?");
    expect(fits.seen[0]?.find((c) => c.agentId === lodi.id)).toMatchObject({ rightHand: true });
    expect(setUp.runs.map((r) => [r.agentId, r.trigger])).toEqual([[lodi.id, "router"]]);
    expect(setUp.seenBy?.sort()).toEqual([lodi.id, f.agent.id].sort());

    // The channel's agent fits best: the right hand stays out of what the message shows as read.
    const work = await route(fixedStrategy({ lodi: 0.3, dev: 0.9 }).strategy, "the build is red again, can you look?");
    expect(work.selected).toEqual([f.agent.id]);
    expect(work.seenBy).toEqual([f.agent.id]);
    const [run] = work.runs;
    expect((await decisionOf(run?.triggerMessageId ?? ""))?.candidates.map((c) => c.agentId)).toEqual([f.agent.id]);

    // Nothing could read it: alone with the channel's one agent, that agent answers (R2), never the right hand.
    const failing: RouterStrategy = { name: "boom", decide: async () => Promise.reject(new Error("down")) };
    expect((await route(failing, "hi")).selected).toEqual([f.agent.id]);

    // A channel with no agent of its own is people talking: nobody is asked.
    await f.db
      .update(schema.channelMembers)
      .set({ autoReply: false })
      .where(eq(schema.channelMembers.agentId, f.agent.id));
    const empty = fixedStrategy({ lodi: 1 });
    expect((await route(empty.strategy, "how do I add a teammate here?")).skipped).toBe("no_candidates");
    expect(empty.seen).toHaveLength(0);
  });

  test("a failing strategy never goes back to the outbox: it is recorded, and the rules decide", async () => {
    f = await setup();
    const failing = (error: Error): RouterStrategy => ({ name: "boom", decide: async () => Promise.reject(error) });
    // Ana is alone in #general with Dev: the rule sends it there.
    const alone = await post("hi");
    const result = await routeMessage(
      { db: f.db, strategy: failing(new ProviderError("overloaded", true)), policy },
      { orgId: f.org.id, messageId: alone.id },
    );
    expect(result).toMatchObject({ selected: [f.agent.id], decidedBy: { step: "rule", rule: "only_agent" } });
    const [decision] = await f.db.select().from(schema.routingDecisions);
    expect(decision).toMatchObject({ strategy: "rule:only_agent", error: "boom: overloaded" });
  });
});

describe("LLM strategy (end to end through the outbox)", () => {
  test("a message without mentions is routed by the router model; the picked agent replies", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    f = await setup({
      reply: (req) => {
        if (!req.outputSchema) return { chunks: ["On it."] };
        signals.push(req.signal);
        return {
          chunks: ['{"needs_agent":0.9,"scores":[{"handle":"dev","score":0.88}],"reason":"build question"}'],
          usage: { inputTokens: 300, outputTokens: 20 },
        };
      },
    });
    const handlers = createJobHandlers({ ...f.jobDeps, router: { enabled: true, model: "claude-haiku-5-5" } });
    await post("why is the build failing?");
    await drainOutbox(f.db, handlers);

    const routerCall = f.provider.calls[0]?.request;
    expect(routerCall?.model).toBe("claude-haiku-5-5");
    // The least thinking Haiku allows, a short answer, and 8 s at most.
    expect(routerCall?.effort).toBe("none");
    expect(routerCall?.maxTokens).toBe(512);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(systemText(routerCall?.system ?? "")).toContain("Answer at once, without deliberating.");
    expect(JSON.stringify(routerCall?.outputSchema)).toContain('"enum":["dev"]');
    expect(textOf(routerCall?.messages[0]?.content ?? "")).toContain("<message>\n[ana]: why is the build failing?");

    // Asked in the channel: the reply is in the main timeline.
    const main = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
    expect(main.map((m) => m.body)).toEqual(["why is the build failing?", "On it."]);
    const usage = await f.db.select().from(schema.usageRecords);
    expect(usage.map((u) => [u.kind, u.agentId]).sort()).toEqual([
      ["agent", f.agent.id],
      ["router", null],
    ]);
    const [decision] = await f.db.select().from(schema.routingDecisions);
    expect(decision).toMatchObject({
      strategy: "llm:claude-haiku-5-5",
      needsAgentScore: 0.9,
      reason: "model: build question",
      error: null,
    });
    expect(decision?.usageRecordId).toBe(usage.find((u) => u.kind === "router")?.id ?? "");
    // The router's time is the first stage of the run it started.
    const [run] = await f.db.select({ profiles: schema.agentRuns.profiles }).from(schema.agentRuns);
    const [first] = (run?.profiles ?? []) as { stages: { stage: string; ms: number }[] }[];
    expect(first?.stages.map((s) => s.stage).slice(0, 2)).toEqual(["router", "claim"]);
    expect(first?.stages[0]?.ms).toBeGreaterThan(0);
  });

  test("after an agent answers, another agent may join on its own; its reply says nobody called it", async () => {
    f = await setup({
      reply: (req) => {
        if (!req.outputSchema)
          return {
            chunks: [
              JSON.stringify(req.messages).includes("cache") ? "Ok." : "The cache is cold. Can anyone check the tests?",
            ],
          };
        const prompt = textOf(req.messages[0]?.content ?? "");
        // The person's message goes to @dev; @dev's answer brings in @qa.
        return prompt.includes("[@dev]:")
          ? { chunks: ['{"needs_agent":0.3,"scores":[{"handle":"qa","score":0.9}],"reason":"qa owns tests"}'] }
          : { chunks: ['{"needs_agent":0.9,"scores":[{"handle":"dev","score":0.9}],"reason":"dev"}'] };
      },
    });
    const qa = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "QA", handle: "qa", credentialId: f.credential.id, audienceMode: "everyone" },
      { model: "claude-sonnet-5-5" },
    );
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId: qa.id });
    const handlers = createJobHandlers({ ...f.jobDeps, router: { enabled: true, model: "claude-haiku-5-5" } });
    await post("why are the tests slow?");
    await drainOutbox(f.db, handlers);

    const main = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
    const byDev = main.find((m) => m.author.id === f.agent.id);
    const byQa = main.find((m) => m.author.id === qa.id);
    expect(byDev?.meta.joined).toBeUndefined();
    expect(byQa?.meta.joined).toBe(true);
    // QA answers Dev's message: the apps fold a long one (`toAgent`); Dev answers a person.
    expect(byQa?.meta.toAgent).toBe(f.agent.id);
    expect(byDev?.meta.toAgent).toBeUndefined();
    // QA's answer to an answer brings in nobody else.
    expect(main.filter((m) => m.author.type === "agent")).toHaveLength(2);
  });

  test("an org can override the router model; the router is off when disabled", async () => {
    f = await setup({ reply: () => ({ chunks: ['{"needs_agent":0,"scores":[],"reason":"chit-chat"}'] }) });
    await f.db
      .update(schema.organizationSettings)
      .set({ routerModel: "claude-sonnet-5-5" })
      .where(eq(schema.organizationSettings.orgId, f.org.id));
    const strategy = createLlmRouterStrategy({
      gateway: f.gateway,
      resolveModel: async () => "claude-sonnet-5-5",
    });
    const message = await post("lunch?");
    const result = await routeMessage({ db: f.db, strategy, policy }, { orgId: f.org.id, messageId: message.id });
    expect(result.selected).toEqual([]);
    expect(f.provider.calls[0]?.request.model).toBe("claude-sonnet-5-5");

    const off = createJobHandlers({ ...f.jobDeps, router: { enabled: false, model: "claude-haiku-5-5" } });
    await post("anyone?");
    await drainOutbox(f.db, off);
    expect(f.provider.calls).toHaveLength(1);
  });

  test("the org override is resolved per organization by the job handlers", async () => {
    f = await setup({ reply: () => ({ chunks: ['{"needs_agent":0,"scores":[],"reason":""}'] }) });
    await f.db
      .update(schema.organizationSettings)
      .set({ routerModel: "claude-sonnet-5-5" })
      .where(eq(schema.organizationSettings.orgId, f.org.id));
    const handlers = createJobHandlers({ ...f.jobDeps, router: { enabled: true, model: "claude-haiku-5-5" } });
    await post("hello");
    await drainOutbox(f.db, handlers);
    expect(f.provider.calls[0]?.request.model).toBe("claude-sonnet-5-5");
  });
});

describe("what the router reads, and a person's messages in a row", () => {
  /** #general with Walter, a person, and Ada, an agent, besides Ana and Dev. */
  async function team(reply?: NonNullable<Parameters<typeof setup>[0]>["reply"]) {
    f = await setup({ reply });
    const walter = await addMember(f.db, f.org.id, "member", "Walter");
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, userId: walter.id });
    const ada = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Ada", handle: "ada", role: "Marketing", credentialId: f.credential.id, audienceMode: "everyone" },
      { model: "claude-sonnet-5-5" },
    );
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId: ada.id });
    return { ada };
  }
  const ago = (seconds: number) => new Date(Date.now() - seconds * 1000);
  const say = (body: string, secondsAgo: number, meta?: Record<string, unknown>) =>
    insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body,
      meta,
      createdAt: ago(secondsAgo),
    });
  const byAda = (adaId: string, body: string, secondsAgo: number) =>
    insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: adaId, runId: null, hop: 1, stretchId: null },
      body,
      createdAt: ago(secondsAgo),
    });
  /** A judge that records what it read and, as Jev's question asks it to, follows the agent just talked to. */
  function judge() {
    const inputs: RoutingInput[] = [];
    const strategy: RouterStrategy = {
      name: "judge",
      async decide(input) {
        inputs.push(input);
        return {
          agents: input.candidates.map((c) => ({
            agentId: c.agentId,
            score: c.handle === input.continuityHandle ? 0.6 : 0.1,
          })),
          needsAgent: 0.2,
        };
      },
    };
    return { strategy, inputs };
  }
  const deps = (strategy: RouterStrategy) => ({
    db: f.db,
    strategy,
    policy: { ...DEFAULT_ROUTER_POLICY, maxHops: 3 },
    quietMs: ROUTER_QUIET_MS,
  });
  const route = (strategy: RouterStrategy, messageId: string) =>
    routeMessage(deps(strategy), { orgId: f.org.id, messageId });

  test("'boa tarde walter' then 'como esta hoje': one decision on both, for Walter, and no agent", async () => {
    const { ada } = await team();
    // Ada spoke here a few minutes ago, to someone else.
    await byAda(ada.id, "Campanha publicada.", 240);
    const greeting = await say("boa tarde walter", 11);
    const then = await say("como esta hoje", 10);
    const { strategy, inputs } = judge();
    expect((await route(strategy, greeting.id)).skipped).toBe("continued");
    expect((await route(strategy, then.id)).selected).toEqual([]);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]?.message).toEqual({
      id: then.id,
      author: "ana",
      body: "boa tarde walter\ncomo esta hoje",
      names: ["Walter"],
    });
    // Speaking to Walter, Ana continues no talk with Ada.
    expect(inputs[0]?.continuityHandle).toBeNull();
    expect(inputs[0]?.thread).toEqual([{ author: "@ada", body: "Campanha publicada." }]);
    const decisions = await f.db.select().from(schema.routingDecisions);
    expect(decisions.map((d) => [d.messageId, d.selectedAgentIds])).toEqual([[then.id, []]]);
    expect(await f.db.select().from(schema.agentRuns)).toEqual([]);
  });

  test("'boa tarde walter' then '@ada como está hoje': the greeting is decided alone, for nobody, and Ada answers once", async () => {
    const { ada } = await team();
    await byAda(ada.id, "Campanha publicada.", 240);
    const greeting = await say("boa tarde walter", 11);
    const { message: asked } = await insertMessageWithRuns(
      f.db,
      {
        orgId: f.org.id,
        channelId: f.general.id,
        author: { type: "person", userId: f.owner.id },
        body: "@ada como está hoje",
        createdAt: ago(10),
      },
      { startRuns: true },
    );
    const { strategy, inputs } = judge();
    // The mention started its run at once and is never routed: the greeting can't wait on it.
    expect((await route(strategy, greeting.id)).selected).toEqual([]);
    expect((await route(strategy, asked.id)).skipped).toBe("has_mentions");
    expect(inputs.map((i) => i.message.body)).toEqual(["boa tarde walter"]);
    const decisions = await f.db.select().from(schema.routingDecisions);
    expect(decisions.map((d) => [d.messageId, d.selectedAgentIds])).toEqual([[greeting.id, []]]);
    const runs = await f.db.select().from(schema.agentRuns);
    expect(runs.map((r) => [r.agentId, r.trigger, r.triggerMessageId])).toEqual([[ada.id, "mention", asked.id]]);
  });

  test("an answer to an agent's question and a message to a run in progress are no part of a run", async () => {
    await team();
    const question = await say("alguém sabe como configurar o deploy?", 13);
    await say("pode publicar", 12, { answersQuestionId: crypto.randomUUID() });
    const then = await say("e o servidor?", 11);
    await say("manda o link também", 10, { steeredRunIds: [crypto.randomUUID()] });
    const { strategy, inputs } = judge();
    await route(strategy, question.id);
    await route(strategy, then.id);
    // Neither waits on a message the router never decides on, nor reads one as its own.
    expect(inputs.map((i) => i.message.body)).toEqual(["alguém sabe como configurar o deploy?", "e o servidor?"]);
  });

  test("a message stored with microseconds is decided, never taken for its own next message", async () => {
    await team();
    const asked = await say("alguém sabe como configurar o deploy?", 10);
    // Postgres stores now() with microseconds; read back, `createdAt` is cut to milliseconds.
    await f.db
      .update(schema.messages)
      .set({ createdAt: sql`${schema.messages.createdAt} + interval '456 microseconds'` })
      .where(eq(schema.messages.id, asked.id));
    const { strategy, inputs } = judge();
    expect((await route(strategy, asked.id)).skipped).toBeUndefined();
    expect(inputs.map((i) => i.message.body)).toEqual(["alguém sabe como configurar o deploy?"]);
  });

  test("when no step can read it: an earlier talk with Ada, then 'boa tarde walter' and 'como esta hoje', is for nobody", async () => {
    const { ada } = await team();
    await say("@ada faz o relatório", 300);
    await byAda(ada.id, "Feito.", 240);
    const greeting = await say("boa tarde walter", 11);
    const then = await say("como esta hoje", 10);
    const failing: RouterStrategy = { name: "boom", decide: async () => Promise.reject(new Error("down")) };
    expect((await route(failing, greeting.id)).skipped).toBe("continued");
    // R3 would follow Ana's own talk with Ada, but her messages right before this one speak to Walter.
    expect(await route(failing, then.id)).toMatchObject({ selected: [], reason: "mention_needed" });
    expect(await f.db.select().from(schema.agentRuns)).toEqual([]);
  });

  test("'alguém sabe como configurar o deploy?' goes, after the quiet moment, to the agent it is for", async () => {
    const routerCalls: { system: string; prompt: string }[] = [];
    await team((req) => {
      if (!req.outputSchema) return { chunks: ["Configuro sim."] };
      routerCalls.push({ system: systemText(req.system ?? ""), prompt: textOf(req.messages[0]?.content ?? "") });
      return {
        chunks: [
          '{"needs_agent":0.9,"for_everyone":0.1,"scores":[{"handle":"dev","score":0.9},{"handle":"ada","score":0.1}],"reason":"deploy"}',
        ],
      };
    });
    const handlers = createJobHandlers({
      ...f.jobDeps,
      router: { enabled: true, model: "claude-haiku-5-5", quietMs: 300 },
    });
    const asked = await post("alguém sabe como configurar o deploy?");
    await drainOutbox(f.db, handlers);
    // The first call is Ana's question (Dev's answer is routed after it, for anyone else to chime in).
    expect(routerCalls[0]?.system).toContain(
      'asks it or anyone something it can help with ("does anyone know…", "alguém sabe…")',
    );
    expect(routerCalls[0]?.prompt).toContain("<message>\n[ana]: alguém sabe como configurar o deploy?\n</message>");
    const runs = await f.db.select().from(schema.agentRuns);
    expect(runs.map((r) => [r.agentId, r.trigger, r.triggerMessageId])).toEqual([[f.agent.id, "router", asked.id]]);
  });

  test("the slice: the newest messages of the conversation, oldest first, each with its author and who it names", async () => {
    const { ada } = await team();
    await say("de manhã", 3 * 3600);
    for (let i = 14; i >= 1; i--) {
      if (i === 3) await byAda(ada.id, "Walter, a campanha saiu.", i * 60);
      else await say(i === 2 ? "valeu ada" : `mensagem ${i}`, i * 60);
    }
    const asked = await say("e o deploy?", 0);
    const { strategy, inputs } = judge();
    await route(strategy, asked.id);
    const thread = inputs[0]?.thread ?? [];
    expect(thread).toHaveLength(ROUTER_SLICE.messages);
    expect(thread.slice(0, 2)).toEqual([
      { author: "ana", body: "mensagem 12" },
      { author: "ana", body: "mensagem 11" },
    ]);
    expect(thread.slice(-3)).toEqual([
      { author: "@ada", body: "Walter, a campanha saiu.", names: ["Walter"] },
      { author: "ana", body: "valeu ada", names: ["@ada"] },
      { author: "ana", body: "mensagem 1" },
    ]);
    expect(inputs[0]?.message).toEqual({ id: asked.id, author: "ana", body: "e o deploy?" });
  });

  test("the slice: nothing older than 30 minutes", async () => {
    await team();
    await say("antiga", 31 * 60);
    await say("recente", 60);
    const asked = await say("e agora?", 3);
    const { strategy, inputs } = judge();
    await route(strategy, asked.id);
    expect(inputs[0]?.thread).toEqual([{ author: "ana", body: "recente" }]);
  });

  test("the slice's size: each message cut, about 4,000 characters in all", async () => {
    await team();
    for (let i = 10; i >= 1; i--) await say(`${i} ${"x".repeat(1000)} end ${i}`, i * 60);
    const asked = await say("e agora?", 0);
    const { strategy, inputs } = judge();
    await route(strategy, asked.id);
    const thread = inputs[0]?.thread ?? [];
    for (const l of thread) expect(l.body).toHaveLength(ROUTER_SLICE.charsPerMessage);
    // Its start and its end: an offer or a question closes a message.
    expect(thread.every((l) => l.body.includes("…") && l.body.endsWith(` end ${l.body[0]}`))).toBe(true);
    // The newest that fit: 8 messages of 500 characters.
    expect(thread.map((l) => l.body.split(" ")[0])).toEqual(["8", "7", "6", "5", "4", "3", "2", "1"]);
    expect(thread.reduce((n, l) => n + l.body.length, 0)).toBeLessThanOrEqual(ROUTER_SLICE.chars);
  });

  test("'o build quebrou' then 'de novo' a moment later: decided at once, one run and one answer that read both", async () => {
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let called = () => {};
    const firstCall = new Promise<void>((resolve) => {
      called = resolve;
    });
    const requests: string[] = [];
    f = await setup({
      reply: (req, call) => {
        requests.push(JSON.stringify(req.messages));
        if (call > 1) return { chunks: ["Rodei de novo: o build passou."] };
        called();
        return { chunks: ["Oi! Em que posso ajudar?"], hold: released };
      },
    });
    const inputs: RoutingInput[] = [];
    const strategy: RouterStrategy = {
      name: "sure",
      async decide(input) {
        inputs.push(input);
        return { agents: [{ agentId: f.agent.id, score: 0.95 }], needsAgent: 0.95 };
      },
    };
    const handlers = createJobHandlers({
      ...f.jobDeps,
      router: { enabled: true, model: "claude-haiku-5-5", strategy, quietMs: ROUTER_QUIET_MS },
    });
    const events = f.listen(f.general.id);
    const first = await post("o build quebrou");
    const draining = drainOutbox(f.db, handlers);
    // Routed and thinking before the person's next message: nothing waited for it.
    const late = Bun.sleep(1000).then(() => Promise.reject(new Error("the first model call waited")));
    await Promise.race([firstCall, late]);
    const second = await post("de novo");
    release();
    await draining;
    await drainOutbox(f.db, handlers);
    expect(inputs.map((i) => i.message.body)).toEqual(["o build quebrou"]);
    const decisions = await f.db.select().from(schema.routingDecisions);
    expect(decisions.map((d) => d.messageId)).toEqual([first.id]);
    // The follow-up joined the run (the floor), which read it before answering once.
    const runs = await f.db.select().from(schema.agentRuns);
    expect(runs.map((r) => [r.agentId, r.trigger, r.triggerMessageId, r.status])).toEqual([
      [f.agent.id, "router", first.id, "done"],
    ]);
    expect(runs[0]?.pendingMessageIds).toEqual([]);
    expect(requests.at(-1)).toContain("de novo");
    const read = events.filter((e) => e.type === "agent.run.read") as unknown as { messageIds: string[] }[];
    expect(read.flatMap((e) => e.messageIds)).toContain(second.id);
    const said = (await listMessages(f.db, f.owner.id, f.org.id, f.general.id)).filter(
      (m) => m.author.type === "agent",
    );
    expect(said.map((m) => m.body)).toEqual(["Rodei de novo: o build passou."]);
  });

  test("long messages, then a question right after them: every step reads the question", async () => {
    await team();
    for (let i = 9; i >= 1; i--) await say(`erro ${i}: ${"x".repeat(1000)}`, 10 + i);
    const asked = await say("alguém sabe o que é isso?", 10);
    const { strategy, inputs } = judge();
    await route(strategy, asked.id);
    const input = inputs[0];
    if (!input) throw new Error("not decided");
    // The lines before it are cut like the slice's, and the oldest left out, so the question fits what a step reads.
    const lines = input.message.body.split("\n");
    expect(lines).toHaveLength(8);
    expect(lines[0]).toStartWith("erro 7:");
    for (const l of lines.slice(0, -1)) expect(l).toHaveLength(ROUTER_SLICE.charsPerMessage);
    expect(lines.at(-1)).toBe("alguém sabe o que é isso?");
    expect(routerPrompt(input).prompt).toContain("\nalguém sabe o que é isso?\n</message>");
  });

  test("a quote reply to an agent, then one more line: still a reply to that agent when the rules decide", async () => {
    await team();
    const report = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
      body: "O deploy de ontem falhou na migração.",
    });
    const quoted = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "não funcionou de novo",
      replyTo: report.id,
    });
    const more = await post("deu erro 500");
    // Within the quiet window whatever the runner's speed: a slow insert must not split the pair.
    await f.db
      .update(schema.messages)
      .set({ createdAt: new Date(new Date(quoted.createdAt).getTime() + 100) })
      .where(eq(schema.messages.id, more.id));
    const failing: RouterStrategy = { name: "boom", decide: async () => Promise.reject(new Error("down")) };
    const quick = { db: f.db, strategy: failing, policy: { ...DEFAULT_ROUTER_POLICY, maxHops: 3 }, quietMs: 300 };
    expect((await routeMessage(quick, { orgId: f.org.id, messageId: quoted.id })).skipped).toBe("continued");
    expect(await routeMessage(quick, { orgId: f.org.id, messageId: more.id })).toMatchObject({
      selected: [f.agent.id],
      decidedBy: { step: "rule", rule: "reply" },
    });
  });
});

describe("a person alone with the team (R2, ADR 0137)", () => {
  /** #general with Ana, Dev, Theo and Ada; nobody else here. */
  async function team() {
    f = await setup();
    const join = async (name: string) => {
      const a = await createAgent(
        f.db,
        f.owner.id,
        f.org.id,
        { name, handle: name.toLowerCase(), audienceMode: "everyone" },
        { model: "claude-sonnet-5-5" },
      );
      await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId: a.id });
      return a;
    };
    return { theo: await join("Theo"), ada: await join("Ada") };
  }
  /** Scores by handle (0.1 for the others), with the step's other answers. */
  const scored = (scores: Record<string, number>, rest: Omit<RoutingResult, "agents"> = {}): RouterStrategy => ({
    name: "fixed",
    async decide(input) {
      return { agents: input.candidates.map((c) => ({ agentId: c.agentId, score: scores[c.handle] ?? 0.1 })), ...rest };
    },
  });
  const route = (strategy: RouterStrategy, messageId: string) =>
    routeMessage(
      { db: f.db, strategy, policy: { ...DEFAULT_ROUTER_POLICY, maxHops: 3 } },
      { orgId: f.org.id, messageId },
    );
  const DEFAULT = { step: "rule", rule: "default" } as const;

  test("what needs an agent and nobody took goes to the top-scored agent", async () => {
    const { theo } = await team();
    const asked = await post("alguém pode me ajudar com uma coisa?");
    const result = await route(scored({ theo: 0.3 }, { needsAgent: 0.7, reason: "no clear fit" }), asked.id);
    expect(result).toMatchObject({ selected: [theo.id], decidedBy: DEFAULT });
    const [decision] = await f.db
      .select()
      .from(schema.routingDecisions)
      .where(eq(schema.routingDecisions.messageId, asked.id));
    expect(decision).toMatchObject({ strategy: "rule:default", reason: "default; best; fixed: no clear fit" });
    // A decision the team's coordinator stored before ADR 0137 reads as the default it was.
    expect(decidedByOf("rule:coordinator", null)).toEqual({ step: "rule", rule: "default" });
  });

  const ALONE = { step: "rule", rule: "alone" } as const;
  const greet = { needsAgent: 0.1, social: { react: true, emoji: "☀️" } };

  test("a greeting nobody took wakes exactly one agent, the best scored, in a run it may pass on", async () => {
    const { ada } = await team();
    const greeting = await post("bom dia!");
    const result = await route(scored({ ada: 0.3, theo: 0.2 }, { ...greet, reason: "a greeting" }), greeting.id);
    expect(result).toMatchObject({ selected: [ada.id], decidedBy: ALONE });
    expect(result.runs).toHaveLength(1);
    expect(result.reacted).toBeUndefined();
    const [decision] = await f.db
      .select()
      .from(schema.routingDecisions)
      .where(eq(schema.routingDecisions.messageId, greeting.id));
    // No "follow-up" marker: the agent may pass.
    expect(decision).toMatchObject({ strategy: "rule:alone", reason: "alone; best; fixed: a greeting" });
    expect(decidedByOf("rule:alone", null)).toEqual(ALONE);
  });

  /** What the router's own code stored of a decision, before any step's words. */
  const reasonOf = async (messageId: string) =>
    (await f.db.select().from(schema.routingDecisions).where(eq(schema.routingDecisions.messageId, messageId)))[0]
      ?.reason;

  test("a thanks the step heard gets a reaction, not a run", async () => {
    await team();
    const thanks = await post("valeu");
    const thanked = scored({}, { needsAgent: 0.05, social: { react: true, emoji: "🙏" } });
    expect(await route(thanked, thanks.id)).toMatchObject({ selected: [], runs: [] });
    // Nobody, and the decision says what decided: the need for an agent scored under the gate.
    expect(await reasonOf(thanks.id)).toBe("under need gate");
  });

  test("nobody picked on a need score under the gate says so, before the step's words; a step without a score says nothing", async () => {
    await team();
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, userId: bia.id });
    const lunch = await post("vou almoçar, volto em uma hora");
    const low = scored({}, { needsAgent: DEFAULT_ROUTER_POLICY.minScore - 0.3, reason: "small talk" });
    expect(await route(low, lunch.id)).toMatchObject({ selected: [], runs: [] });
    expect(await reasonOf(lunch.id)).toBe("under need gate; fixed: small talk");
    const again = await post("volto em uma hora mesmo");
    expect(await route(scored({}, { reason: "small talk" }), again.id)).toMatchObject({ selected: [], runs: [] });
    expect(await reasonOf(again.id)).toBe("fixed: small talk");
  });

  test("with another person here, a greeting still wakes nobody", async () => {
    await team();
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, userId: bia.id });
    const greeting = await post("bom dia!");
    expect(await route(scored({ ada: 0.3 }, greet), greeting.id)).toMatchObject({ selected: [], runs: [] });
  });

  test("the hour's default picks cap it", async () => {
    const { ada } = await team();
    for (let i = 0; i < DEFAULT_PICKS_PER_HOUR; i++) {
      const greeting = await post(`bom dia ${i}`);
      expect((await route(scored({ ada: 0.3 }, greet), greeting.id)).selected).toEqual([ada.id]);
    }
    const more = await post("bom dia de novo");
    expect(await route(scored({ ada: 0.3 }, greet), more.id)).toMatchObject({ selected: [], runs: [] });
    expect(await reasonOf(more.id)).toBe("under need gate; default cap");
    // Over the gate, it is the cap alone that left it with nobody.
    const asked = await post("alguém pode me ajudar com uma coisa?");
    const needed = scored({ ada: 0.3 }, { needsAgent: 0.7, reason: "no clear fit" });
    expect(await route(needed, asked.id)).toMatchObject({ selected: [], runs: [] });
    expect(await reasonOf(asked.id)).toBe("default cap; fixed: no clear fit");
  });

  test("never on an agent's greeting, a reply in another person's thread, or a greeting to a person", async () => {
    const { ada } = await team();
    const nobody = { selected: [], runs: [] };
    const agentSaid = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: ada.id, runId: null, hop: 1, stretchId: null },
      body: "Bom dia!",
    });
    expect((await route(scored({ theo: 0.3 }, greet), agentSaid.id)).selected ?? []).toEqual([]);
    // Bia wrote the thread's first message and left the channel since.
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    const hers = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: bia.id },
      body: "deploy de hoje às 18h",
    });
    const inHers = await post("bom dia!", hers.id);
    expect(await route(scored({ ada: 0.3 }, greet), inHers.id)).toMatchObject(nobody);
    const toBia = await post("bom dia bia");
    expect(await route(scored({ ada: 0.3 }, greet), toBia.id)).toMatchObject(nobody);
  });

  test("never an agent the person can't talk to, however well it scores", async () => {
    const { theo, ada } = await team();
    await f.db
      .update(schema.agents)
      .set({ ownerUserId: null, audienceMode: "owner" })
      .where(eq(schema.agents.id, ada.id));
    const greeting = await post("bom dia!");
    const result = await route(scored({ ada: 0.9, theo: 0.3 }, greet), greeting.id);
    expect(result).toMatchObject({ selected: [theo.id], decidedBy: ALONE });
  });

  test("when no step can read it, the best placed agent answers, in a run it may pass on", async () => {
    await team();
    const failing: RouterStrategy = { name: "boom", decide: async () => Promise.reject(new Error("down")) };
    const asked = await post("alguém viu o relatório?");
    // Nobody scored: the oldest agent here.
    expect(await route(failing, asked.id)).toMatchObject({ selected: [f.agent.id], decidedBy: DEFAULT });
  });

  describe("a workspace admin's instruction for one agent's area", () => {
    /** Low need (it asks nothing), one agent far ahead: how a standing instruction scores. */
    const instruction = scored({ ada: 0.45, theo: 0.18 }, { needsAgent: 0.1, reason: "an instruction" });
    const room = async () => {
      const agents = await team();
      const bia = await addMember(f.db, f.org.id, "member", "Bia");
      const walt = await addMember(f.db, f.org.id, "admin", "Walt");
      await f.db.insert(schema.channelMembers).values([
        { orgId: f.org.id, channelId: f.general.id, userId: bia.id },
        { orgId: f.org.id, channelId: f.general.id, userId: walt.id },
      ]);
      const postAs = (userId: string, body: string) =>
        postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, f.org.id, f.general.id, { body });
      return { ...agents, bia, walt, postAs };
    };
    const SAID = "whoever asks about invoices, send them to the billing page";

    test("from the owner, goes to the agent far ahead, under the need gate", async () => {
      const { ada } = await room();
      const byOwner = await post(SAID);
      expect(await route(instruction, byOwner.id)).toMatchObject({ selected: [ada.id] });
      expect(await reasonOf(byOwner.id)).toBe(`${ADMIN_LEAD}; fixed: an instruction`);
    });

    test("from an administrator, the same", async () => {
      const { ada, walt, postAs } = await room();
      const byAdmin = await postAs(walt.id, SAID);
      expect(await route(instruction, byAdmin.id)).toMatchObject({ selected: [ada.id] });
    });

    test("from a member, nobody: the need gate stands", async () => {
      const { bia, postAs } = await room();
      const byMember = await postAs(bia.id, SAID);
      expect(await route(instruction, byMember.id)).toMatchObject({ selected: [], runs: [] });
      expect(await reasonOf(byMember.id)).toBe("under need gate; fixed: an instruction");
    });

    test("an owner's chatter gets nobody: no clear lead, or people talking among themselves", async () => {
      const { bia, postAs } = await room();
      const lunch = await post("lunch at noon today");
      expect(await route(scored({ ada: 0.2, theo: 0.15 }, { needsAgent: 0.1 }), lunch.id)).toMatchObject({
        selected: [],
      });
      const close = await post("the campaign numbers look fine to me");
      expect(await route(scored({ ada: 0.45, theo: 0.3 }, { needsAgent: 0.1 }), close.id)).toMatchObject({
        selected: [],
      });
      await postAs(bia.id, "did the invoices go out?");
      const answer = await post("yes, all of them went out this morning");
      expect(await route(instruction, answer.id)).toMatchObject({ selected: [] });
    });

    test("right after another agent spoke, a short one still goes to the lead, never to that agent as a follow-up", async () => {
      const { ada, theo } = await room();
      await insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        author: { type: "agent", agentId: theo.id, runId: null, hop: 1, stretchId: null },
        body: "The weekly report is up.",
      });
      const short = await post("invoice questions go to the billing page");
      expect(await route(instruction, short.id)).toMatchObject({ selected: [ada.id] });
      expect(await reasonOf(short.id)).toBe(`${ADMIN_LEAD}; fixed: an instruction`);
    });

    test("in another person's thread, nobody: it is their conversation", async () => {
      const { theo, bia, postAs } = await room();
      const hers = await postAs(bia.id, "can someone look at last month's numbers?");
      await insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        threadId: hers.id,
        author: { type: "agent", agentId: theo.id, runId: null, hop: 1, stretchId: null },
        body: "Looking now.",
      });
      const inHers = await post(SAID, hers.id);
      expect(await route(instruction, inHers.id)).toMatchObject({ selected: [] });
    });
  });
});

describe("a question to each agent, then one fact they share", () => {
  for (const [lang, each, shared] of [
    ["pt-BR", "como tá o limite de uso de vocês?", "quanto de cpu e ram nossa máquina tá usando agora?"],
    ["en", "how are your usage limits looking, all of you?", "how much cpu and ram is our machine using right now?"],
  ] as const) {
    test(`both answer the first; one answers the second, while both are still at work (${lang})`, async () => {
      f = await setup();
      const theo = await createAgent(
        f.db,
        f.owner.id,
        f.org.id,
        { name: "Theo", handle: "theo", audienceMode: "everyone" },
        { model: "claude-sonnet-5-5" },
      );
      await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId: theo.id });
      const deps = (scores: Record<string, number>, forEveryone: number) => ({
        db: f.db,
        strategy: fixedStrategy(scores, forEveryone).strategy,
        policy: { ...DEFAULT_ROUTER_POLICY, maxHops: 3 },
      });
      const first = await post(each);
      const both = await routeMessage(deps({ dev: 0.9, theo: 0.9 }, 0.9), { orgId: f.org.id, messageId: first.id });
      expect([...(both.selected ?? [])].sort()).toEqual([f.agent.id, theo.id].sort());

      const second = await post(shared);
      const [stored] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, second.id));
      // Neither run in progress takes it on its own: the router decides who it is for.
      expect(stored?.meta.steeredRunIds).toBeUndefined();
      const one = await routeMessage(deps({ dev: 0.8, theo: 0.7 }, 0.1), { orgId: f.org.id, messageId: second.id });
      expect(one.selected).toEqual([f.agent.id]);
      const runs = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, theo.id));
      expect(runs.flatMap((r) => r.pendingMessageIds)).not.toContain(second.id);
    });
  }
});

describe("named agents, a lone agent's follow-ups and system lines", () => {
  const ago = (seconds: number) => new Date(Date.now() - seconds * 1000);
  const say = (body: string, secondsAgo = 0) =>
    insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body,
      createdAt: ago(secondsAgo),
    });
  const byAgent = (agentId: string, body: string, secondsAgo: number, meta?: Record<string, unknown>) =>
    insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId, runId: null, hop: 1, stretchId: null },
      body,
      meta,
      createdAt: ago(secondsAgo),
    });
  /** A step that hears every agent as unneeded (or what `extra` says), counting its calls. */
  const quiet = (extra: Partial<RoutingResult> = {}) => {
    const inputs: RoutingInput[] = [];
    const strategy: RouterStrategy = {
      name: "quiet",
      async decide(input) {
        inputs.push(input);
        return { agents: input.candidates.map((c) => ({ agentId: c.agentId, score: 0.1 })), needsAgent: 0.1, ...extra };
      },
    };
    return { strategy, inputs };
  };
  const route = (strategy: RouterStrategy, messageId: string, more: Partial<Parameters<typeof routeMessage>[0]> = {}) =>
    routeMessage(
      { db: f.db, strategy, policy: { ...DEFAULT_ROUTER_POLICY, maxHops: 3 }, ...more },
      { orgId: f.org.id, messageId },
    );
  async function withAda() {
    const ada = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Ada", handle: "ada", role: "Marketing", credentialId: f.credential.id, audienceMode: "everyone" },
      { model: "claude-sonnet-5-5" },
    );
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId: ada.id });
    return ada;
  }

  test("a person's message is decided at once, typing or not; their next message already here decides for both", async () => {
    f = await setup();
    const ada = await withAda();
    const sure = quiet({ agents: [{ agentId: ada.id, score: 0.95 }], needsAgent: 0.95 }).strategy;
    const handlers = createJobHandlers({
      ...f.jobDeps,
      router: { enabled: true, model: "claude-haiku-5-5", strategy: sure, quietMs: ROUTER_QUIET_MS },
    });
    const decided = async (body: string, typing = false) => {
      const m = await post(body);
      if (typing)
        await f.pubsub.publish(typingTopic, {
          type: "user.typing",
          channelId: f.general.id,
          threadId: null,
          userId: f.owner.id,
          ttlMs: 6000,
        });
      await drainOutbox(f.db, handlers, { skipKinds: ["agent_run.execute"] });
      // Its run done, the next message is the router's again (not the floor's).
      await f.db.update(schema.agentRuns).set({ status: "done" });
      return Date.now() - new Date(m.createdAt).getTime();
    };
    // From the message's own time: what the router took, the insert's jobs and its own reads included. A wait would be
    // the quiet window at least (or the typing's 6 s): under it is at once, however busy the machine (a fixed 400 ms
    // failed on a loaded CI runner at 573).
    expect(await decided("alguém viu a campanha")).toBeLessThan(ROUTER_QUIET_MS);
    expect(await decided("ada, olha isso", true)).toBeLessThan(ROUTER_QUIET_MS);
    const execute = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
    expect(execute).toHaveLength(2);
    for (const job of execute) expect(Number(job.payload.routerMs)).toBeLessThan(ROUTER_QUIET_MS);
    // Not waited for, the person's next message already here still decides for both.
    const first = await say("ada, olha isso", 1);
    await say("o relatório de ontem");
    const res = await route(quiet().strategy, first.id, { quietMs: ROUTER_QUIET_MS });
    expect(res.skipped).toBe("continued");
  });

  test("a message naming several agents and no person goes to each of them, unless it speaks to one", async () => {
    f = await setup();
    const ada = await withAda();
    const all = await say("oi ada e dev, vocês estão aí?");
    expect(new Set((await route(quiet().strategy, all.id)).selected)).toEqual(new Set([ada.id, f.agent.id]));
    // "Ada, ask Dev…" speaks to Ada (`SPOKEN_TO`): she asks Dev herself.
    const one = await say("ada, pede pro dev o relatório");
    const spoken = quiet({
      agents: [
        { agentId: ada.id, score: 0.9 },
        { agentId: f.agent.id, score: 0.2 },
      ],
      needsAgent: 0.9,
      addressee: ada.id,
    });
    expect((await route(spoken.strategy, one.id)).selected).toEqual([ada.id]);
    // Named apart, with no addressee heard: still the policy's one pick, never both.
    const apart = await say("ada pergunta pro dev qual o email mais recente");
    const scored = quiet({
      agents: [
        { agentId: ada.id, score: 0.9 },
        { agentId: f.agent.id, score: 0.2 },
      ],
      needsAgent: 0.9,
    });
    expect((await route(scored.strategy, apart.id)).selected).toEqual([ada.id]);
    // A short word between them is no list: "ada, ask dev" names them apart.
    const asks = await say("ada, ask dev for the report");
    expect((await route(scored.strategy, asks.id)).selected).toEqual([ada.id]);
    const listed = await say("ada and dev, are you there?");
    expect(new Set((await route(quiet().strategy, listed.id)).selected)).toEqual(new Set([ada.id, f.agent.id]));
  });

  /** The channel's responsible agent (ADR 0095). */
  const leadIs = (agentId: string) =>
    f.db.update(schema.channels).set({ leadAgentId: agentId }).where(eq(schema.channels.id, f.general.id));
  const reasonOf = async (messageId: string) =>
    (
      await f.db
        .select({ reason: schema.routingDecisions.reason })
        .from(schema.routingDecisions)
        .where(eq(schema.routingDecisions.messageId, messageId))
    )[0]?.reason;
  /** A step that hears the message as said to every agent, each with its own answer (best first). */
  const toEveryone = (ids: string[]) =>
    quiet({
      agents: ids.map((agentId, i) => ({ agentId, score: 0.9 - i * 0.2 })),
      needsAgent: 0.9,
      forEveryone: 0.9,
    });

  test("what is said to the room goes to the channel's responsible agent alone, told it answers for the team", async () => {
    f = await setup();
    const ada = await withAda();
    // No responsible agent: each answers.
    const before = await say("gente, alguém já fechou as notas fiscais de março?");
    expect(new Set((await route(toEveryone([f.agent.id, ada.id]).strategy, before.id)).selected)).toEqual(
      new Set([ada.id, f.agent.id]),
    );
    // They answered: what comes next starts runs of its own.
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.status, "queued"));
    await leadIs(ada.id);
    const room = await say("e as de abril, alguém já fechou?");
    expect((await route(toEveryone([f.agent.id, ada.id]).strategy, room.id)).selected).toEqual([ada.id]);
    expect(await reasonOf(room.id)).toBe("lead");
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, room.id));
    if (!run) throw new Error("no run");
    const text = systemText((await buildRunContext(f.db, run, ada, { maxMessages: 10, mayPass: true })).system);
    expect(text).toContain(WHY_LEAD_CALLED);
    expect(text).not.toContain(WHY_YOU_WERE_CALLED);
    // Listed by name, each of them answers.
    const listed = await say("ada e dev, vocês estão aí?");
    expect(new Set((await route(quiet().strategy, listed.id)).selected)).toEqual(new Set([ada.id, f.agent.id]));
  });

  test("the step's own pick of the lead for a room question is its turn as the lead; said to it, an ordinary one", async () => {
    f = await setup();
    const ada = await withAda();
    await leadIs(ada.id);
    const fits = (addressee?: string) =>
      quiet({
        agents: [
          { agentId: ada.id, score: 0.9 },
          { agentId: f.agent.id, score: 0.2 },
        ],
        needsAgent: 0.9,
        ...(addressee ? { addressee } : {}),
      });
    const room = await say("pessoal, o que acharam do resumo de março?");
    expect((await route(fits().strategy, room.id)).selected).toEqual([ada.id]);
    expect(await reasonOf(room.id)).toBe("lead");
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.status, "queued"));
    const toHer = await say("ada, o que achou do resumo de abril?", 0);
    expect((await route(fits(ada.id).strategy, toHer.id)).selected).toEqual([ada.id]);
    expect((await reasonOf(toHer.id)) ?? "").not.toStartWith("lead");
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.status, "queued"));
    // Right after a talk with the lead, a question to the room is still the lead's to answer for the team.
    await byAgent(ada.id, "Achei bom, só faltam os números de abril.", 0);
    const again = await say("pessoal, alguém sabe quem vai fechar os números de abril e quando?", 0);
    expect((await route(fits().strategy, again.id)).selected).toEqual([ada.id]);
    expect(await reasonOf(again.id)).toBe("lead");
  });

  test("the responsible agent's own message brings no colleague in: it answers for the team", async () => {
    f = await setup();
    const ada = await withAda();
    const asks = await byAgent(ada.id, "dev, você consegue revisar os números de março?", 0);
    const step = quiet({ agents: [{ agentId: f.agent.id, score: 0.9 }], needsAgent: 0.9 });
    // Not the lead: its question to a colleague may bring that colleague in.
    expect((await route(step.strategy, asks.id)).skipped).toBeUndefined();
    await leadIs(ada.id);
    const again = await byAgent(ada.id, "dev, e os de abril, você revisa?", 0);
    expect((await route(step.strategy, again.id)).skipped).toBe("lead_spoke");
  });

  test("with no step to read the room (AI plans only), what is said to it goes to the responsible agent, else the oldest", async () => {
    f = await setup();
    const ada = await withAda();
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, userId: bia.id });
    const none: RouterStrategy = {
      name: "none",
      decide: async () => {
        throw new RouterSkip();
      },
    };
    const before = await say("alguém sabe quando vence o certificado do site?", 50);
    expect((await route(none, before.id)).selected).toEqual([f.agent.id]);
    expect(await reasonOf(before.id)).toBe("default; best");
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.status, "queued"));
    await leadIs(ada.id);
    const room = await say("e o domínio, alguém sabe quando vence?", 40);
    expect((await route(none, room.id)).selected).toEqual([ada.id]);
    expect(await reasonOf(room.id)).toBe("lead; default");
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.status, "queued"));
    // An ok, or what names another agent, still needs an @.
    const thanks = await say("valeu", 30);
    expect(await route(none, thanks.id)).toMatchObject({ selected: [], reason: "mention_needed" });
    const toDev = await say("dev, quando foi o último deploy?", 20);
    expect(await route(none, toDev.id)).toMatchObject({ selected: [], reason: "mention_needed" });
  });

  test("with no step to read it, a person answering an agent keeps talking with it, not in another person's thread", async () => {
    f = await setup();
    const ada = await withAda();
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, userId: bia.id });
    const none: RouterStrategy = {
      name: "none",
      decide: async () => {
        throw new RouterSkip();
      },
    };
    // Ada spoke first: no earlier message of the person's makes it a follow-up of their own.
    await byAgent(ada.id, "Bom dia! O certificado do site vence dia 20. Quer que eu renove?", 40);
    const next = await say("quero, e o domínio vence quando?", 30);
    expect((await route(none, next.id)).selected).toEqual([ada.id]);
    const [decision] = await f.db
      .select()
      .from(schema.routingDecisions)
      .where(eq(schema.routingDecisions.messageId, next.id));
    expect(decision?.strategy).toBe("rule:follow_up");
    // An ok still needs an @.
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.status, "queued"));
    const thanks = await say("valeu", 20);
    expect(await route(none, thanks.id)).toMatchObject({ selected: [], reason: "mention_needed" });
    // In Bia's thread, where Ada spoke hours ago, the person's message wakes nobody.
    const at = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000);
    const root = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: bia.id },
      body: "lista de compras do escritório",
      createdAt: at(4 * 3600),
    });
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: root.id,
      author: { type: "agent", agentId: ada.id, runId: null, hop: 1, stretchId: null },
      body: "Anotei café e papel.",
      createdAt: at(3 * 3600),
    });
    const inThread = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: root.id,
      author: { type: "person", userId: f.owner.id },
      body: "e o açúcar, alguém anotou também?",
      createdAt: at(10),
    });
    expect(await route(none, inThread.id)).toMatchObject({ selected: [], reason: "mention_needed" });
  });

  test("with no step to read it, an agent that just spoke in a thread doesn't take what is said to the room", async () => {
    f = await setup();
    const ada = await withAda();
    const none: RouterStrategy = {
      name: "none",
      decide: async () => {
        throw new RouterSkip();
      },
    };
    const root = await say("lista de compras do escritório", 4 * 3600);
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: root.id,
      author: { type: "agent", agentId: ada.id, runId: null, hop: 1, stretchId: null },
      body: "Anotei café e papel.",
      createdAt: ago(30),
    });
    const room = await say("alguém sabe o horário da reunião de hoje?", 10);
    expect((await route(none, room.id)).selected).toEqual([f.agent.id]);
    expect(await reasonOf(room.id)).toBe("default; best");
  });

  test("with no step to read the room, the responsible agent's picks stop at the hour's cap, and the decision says so", async () => {
    f = await setup();
    const ada = await withAda();
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, userId: bia.id });
    const none: RouterStrategy = {
      name: "none",
      decide: async () => {
        throw new RouterSkip();
      },
    };
    await leadIs(ada.id);
    for (let i = 0; i < DEFAULT_PICKS_PER_HOUR; i++) {
      const asked = await say(`alguém pode ver o item ${i} da lista?`, 60 - i);
      expect((await route(none, asked.id)).selected).toEqual([ada.id]);
    }
    const capped = await say("e o último item, alguém pode ver?", 0);
    expect(await route(none, capped.id)).toMatchObject({ selected: [], reason: "mention_needed" });
    expect(await reasonOf(capped.id)).toBe("default cap");
  });

  test("a default pick goes to the responsible agent, but not while it is at work here", async () => {
    f = await setup();
    const ada = await withAda();
    await leadIs(ada.id);
    const anyone = await say("alguém aí?");
    expect((await route(quiet().strategy, anyone.id)).selected).toEqual([ada.id]);
    expect(await reasonOf(anyone.id)).toBe("lead; alone");
    // Its turn working in the channel: what is said to the room keeps the step's picks instead of waiting for it.
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.agentId, ada.id));
    const busy = await say("e as notas de abril, vocês já fecharam?");
    expect(new Set((await route(toEveryone([f.agent.id, ada.id]).strategy, busy.id)).selected)).toEqual(
      new Set([ada.id, f.agent.id]),
    );
  });

  test("what speaks to another agent, replies to it or clearly fits it keeps its pick", async () => {
    f = await setup();
    const ada = await withAda();
    await leadIs(ada.id);
    const settle = () =>
      f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.status, "queued"));
    // The step's clear choice of another agent for a default pick.
    const fits = await say("o certificado do site vence quando?");
    const clear = quiet({ best: { agentId: f.agent.id, confidence: 0.95 }, needsAgent: 0.6 });
    expect((await route(clear.strategy, fits.id)).selected).toEqual([f.agent.id]);
    expect(await reasonOf(fits.id)).toBe("default; best");
    await settle();
    // Said to one agent.
    const one = await say("dev, qual foi o último deploy?");
    const spoken = quiet({
      agents: [
        { agentId: f.agent.id, score: 0.9 },
        { agentId: ada.id, score: 0.2 },
      ],
      needsAgent: 0.9,
      addressee: f.agent.id,
    });
    expect((await route(spoken.strategy, one.id)).selected).toEqual([f.agent.id]);
    await settle();
    // A greeting to one agent, alone with the agents.
    const hello = await say("bom dia dev", 0);
    const greeting = quiet({ addressee: f.agent.id, social: { react: true, emoji: "☀️" } });
    expect((await route(greeting.strategy, hello.id)).selected).toEqual([f.agent.id]);
  });

  test("a quote reply to one agent heard as said to everyone keeps the step's picks", async () => {
    f = await setup();
    const ada = await withAda();
    const bia = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Bia", handle: "bia", role: "Finance", credentialId: f.credential.id, audienceMode: "everyone" },
      { model: "claude-sonnet-5-5" },
    );
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId: bia.id });
    await leadIs(ada.id);
    const report = await byAgent(f.agent.id, "Fechei as notas fiscais de março.", 30);
    const quote = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "ficou ótimo! vocês concordam com os valores?",
      replyTo: report.id,
    });
    const everyone = quiet({
      agents: [
        { agentId: f.agent.id, score: 0.9 },
        { agentId: bia.id, score: 0.7 },
        { agentId: ada.id, score: 0.2 },
      ],
      needsAgent: 0.9,
      forEveryone: 0.9,
    });
    expect(new Set((await route(everyone.strategy, quote.id)).selected)).toEqual(new Set([f.agent.id, bia.id]));
  });

  test("a notice only the responsible agent reads never makes it the agent people were talking to", async () => {
    f = await setup();
    const ada = await withAda();
    await leadIs(ada.id);
    await byAgent(f.agent.id, "Fechei as notas fiscais de março.", 60);
    await byAgent(ada.id, "Work another agent ended here, for the channel's responsible agent.", 30, {
      notice: { kind: "channel_work", text: "Fechei as notas fiscais de março.", from: "@dev" },
    });
    const next = await say("e as de abril?");
    expect((await route(quiet().strategy, next.id)).selected).toEqual([f.agent.id]);
  });

  test("the channel's one agent gets a short follow-up within 10 minutes of speaking, whatever the need score", async () => {
    f = await setup();
    await byAgent(f.agent.id, "Publiquei o relatório da semana.", 120);
    const followUp = await say("e o relatório?");
    const res = await route(quiet().strategy, followUp.id);
    expect(res.selected).toEqual([f.agent.id]);
    const [decision] = await f.db
      .select()
      .from(schema.routingDecisions)
      .where(eq(schema.routingDecisions.messageId, followUp.id));
    expect(decision?.reason?.startsWith("follow-up")).toBe(true);
    // A thanks the step heard still gets the agent's reaction, not a run.
    const thanks = await say("valeu");
    expect((await route(quiet({ social: { react: true, emoji: "🙏" } }).strategy, thanks.id)).selected).toEqual([]);
  });

  test("a short message long after the lone agent spoke still needs the need score", async () => {
    f = await setup();
    await byAgent(f.agent.id, "Publiquei o relatório da semana.", 20 * 60);
    const late = await say("e o relatório?");
    expect((await route(quiet().strategy, late.id)).selected).toEqual([]);
  });

  test("no agent chimes in on a system line: an approval card, a work's status line or report", async () => {
    f = await setup();
    const ada = await withAda();
    const { strategy, inputs } = quiet({ agents: [{ agentId: f.agent.id, score: 1 }], needsAgent: 1 });
    for (const meta of [
      { approvalId: crypto.randomUUID() },
      { workUpdate: { id: crypto.randomUUID(), seq: 1 } },
      { workEnd: { id: crypto.randomUUID(), status: "done" } },
      { bodyCode: "action_approvals" },
    ]) {
      const line = await byAgent(ada.id, "Aprovação pedida: merge do PR.", 0, meta);
      expect((await route(strategy, line.id)).skipped).toBe("system_line");
    }
    expect(inputs).toHaveLength(0);
    // Her own words still may bring Dev in.
    const said = await byAgent(ada.id, "Dev, consegue revisar o PR?", 0);
    expect((await route(strategy, said.id)).selected).toEqual([f.agent.id]);
  });
});
