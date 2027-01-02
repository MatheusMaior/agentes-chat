import { afterEach, describe, expect, test } from "bun:test";
import { asc, eq, schema } from "@agenteschat/db";
import { type ModelRequest, systemText } from "@agenteschat/providers";
import type { FakeReply } from "@agenteschat/providers/testing";
import {
  createAgent,
  createAgentRuns,
  drainOutbox,
  insertMessage,
  onConsultedRunFinished,
  openAgentDm,
  openDm,
  postPersonMessage,
} from "../src";
import { decideTurnEnd, VERDICT_QUESTION } from "../src/continuation";
import { unreachedNote } from "../src/messages";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;

afterEach(async () => {
  await f?.machineHub?.stop();
  await f?.close();
});

const youAre = (request: ModelRequest, name: string) =>
  systemText(request.system).includes(`You are ${name} (@${name.toLowerCase()})`);

const lastUserText = (request: ModelRequest) => {
  for (let i = request.messages.length - 1; i >= 0; i--) {
    const m = request.messages[i];
    if (m?.role !== "user") continue;
    return typeof m.content === "string"
      ? m.content
      : m.content.map((b) => (b.type === "text" ? b.text : "")).join("\n");
  }
  return "";
};

const addAgent = (fx: Fixture, name: string, handle = name.toLowerCase()) =>
  createAgent(
    fx.db,
    fx.owner.id,
    fx.org.id,
    { name, handle, role: "Operations", credentialId: fx.credential.id },
    { model: "claude-sonnet-5-5" },
  );

describe("unreached and multi-message replies in agent consultations", () => {
  test("holds turn-1 draft on unreached in an agents' DM so a short turn-2 clarification never truncates the consultation answer", async () => {
    const longDraft = `Detailed report for client Acme: ${"A".repeat(1200)} (same figure @ops reported on 30/12).`;
    let infraCalls = 0;
    let infraId = "";

    f = await setup({
      askAgent: true,
      judge: (kind, _id, _state, _q, req) => {
        if (kind === "follow_through" && req.agentId === infraId) return infraCalls === 1 ? "continue" : "done";
        if (kind === "held_reply" && req.agentId === infraId) return "held";
        if (kind === "note_reply") return 0.9;
        return undefined;
      },
      reply: (request): FakeReply => {
        if (youAre(request, "Infra")) {
          infraCalls++;
          if (infraCalls === 1) return { chunks: [longDraft] };
          return {
            chunks: ["No pending action for @ops; the reference was historical only. Full reply is above."],
          };
        }
        const last = lastUserText(request);
        if (last.includes("did with the work you handed it") || last.includes("Note from @infra")) {
          return { chunks: ["Forwarded to client."] };
        }
        if (JSON.stringify(request.messages.at(-1)?.content).includes("tool_result")) {
          return { chunks: ["Checking with @infra."] };
        }
        return {
          chunks: [],
          toolUses: [{ name: "tell_agent", input: { agent: "@infra", message: "Prepare the full Acme report." } }],
        };
      },
    });

    const infra = await addAgent(f, "Infra");
    infraId = infra.id;
    await addAgent(f, "Ops");

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev ask infra for the full Acme report",
    });
    await drainOutbox(f.db, f.handlers);

    // Turn 2 must be told the draft was held (not posted yet), and only one message is posted in the agents' DM.
    const infraRequests = f.provider.calls.filter((c) => youAre(c.request, "Infra"));
    expect(infraRequests).toHaveLength(2);
    const turn2 = infraRequests[1];
    if (!turn2) throw new Error("expected turn-2 request");
    expect(lastUserText(turn2.request)).toContain("Not posted yet: nobody has seen your reply above.");

    const dm = await openAgentDm(f.db, f.org.id, f.agent.id, infra.id);
    const infraDmMessages = await f.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.channelId, dm.id))
      .orderBy(asc(schema.messages.createdAt));
    const infraPosts = infraDmMessages.filter((m) => m.authorAgentId === infra.id);
    expect(infraPosts).toHaveLength(1);
    expect(infraPosts[0]?.body).toBe(longDraft);

    const [consultation] = await f.db
      .select()
      .from(schema.agentConsultations)
      .where(eq(schema.agentConsultations.targetAgentId, infra.id));
    expect(consultation?.status).toBe("answered");
    expect(consultation?.answer).toBe(longDraft);
  });

  test("publishes the held turn-1 draft intact when turn 2 ends with no text after unreached in an agents' DM", async () => {
    const longDraft = `Complete ledger summary for client Beta: ${"B".repeat(900)} (per @ops note from 30/12).`;
    let infraCalls = 0;
    let infraId = "";

    f = await setup({
      askAgent: true,
      judge: (kind, _id, _state, _q, req) => {
        if (kind === "follow_through" && req.agentId === infraId) return infraCalls === 1 ? "continue" : "done";
        if (kind === "note_reply") return 0.9;
        return undefined;
      },
      reply: (request): FakeReply => {
        if (youAre(request, "Infra")) {
          infraCalls++;
          if (infraCalls === 1) return { chunks: [longDraft] };
          return { chunks: [] };
        }
        const last = lastUserText(request);
        if (last.includes("did with the work you handed it") || last.includes("Note from @infra")) {
          return { chunks: ["Done."] };
        }
        if (JSON.stringify(request.messages.at(-1)?.content).includes("tool_result")) {
          return { chunks: ["Checking with @infra."] };
        }
        return {
          chunks: [],
          toolUses: [{ name: "tell_agent", input: { agent: "@infra", message: "Prepare the Beta summary." } }],
        };
      },
    });

    const infra = await addAgent(f, "Infra");
    infraId = infra.id;
    await addAgent(f, "Ops");

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev ask infra for the Beta summary",
    });
    await drainOutbox(f.db, f.handlers);

    const [consultation] = await f.db
      .select()
      .from(schema.agentConsultations)
      .where(eq(schema.agentConsultations.targetAgentId, infra.id));
    expect(consultation?.status).toBe("answered");
    expect(consultation?.answer).toBe(longDraft);
  });

  test("settleOwed preserves all reply messages from the same target run within the consultation DM, excludes out-of-scope messages, and respects ANSWER_MAX", async () => {
    f = await setup({ askAgent: true });
    const infra = await addAgent(f, "Infra");
    const dm = await openAgentDm(f.db, f.org.id, f.agent.id, infra.id);

    const askerMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "@dev send the complete financial breakdown",
    });
    const [askerRun] = await f.db.transaction((tx) => createAgentRuns(tx, askerMsg, [f.agent.id], "mention"));
    if (!askerRun) throw new Error("expected asker run");

    // Another run in the same DM (already finished) whose message must NOT leak into this consultation.
    const otherTrigger = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "agent", agentId: f.agent.id, runId: askerRun.id, hop: 1 },
      body: "Unrelated earlier question.",
    });
    const [otherRun] = await f.db.transaction((tx) => createAgentRuns(tx, otherTrigger, [infra.id], "dm"));
    if (!otherRun) throw new Error("expected other run");
    const otherReply = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "agent", agentId: infra.id, runId: otherRun.id, hop: 1 },
      body: "UNRELATED_OTHER_RUN_REPLY",
    });
    await f.db
      .update(schema.agentRuns)
      .set({ status: "done", replyMessageId: otherReply.id })
      .where(eq(schema.agentRuns.id, otherRun.id));

    const trigger = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "agent", agentId: f.agent.id, runId: askerRun.id, hop: 1 },
      body: "Send the complete financial breakdown.",
    });
    const [targetRun] = await f.db.transaction((tx) => createAgentRuns(tx, trigger, [infra.id], "dm"));
    if (!targetRun) throw new Error("expected target run");

    // Out-of-scope message from the SAME run posted to a different channel (#general).
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: infra.id, runId: targetRun.id, hop: 1 },
      body: "OUT_OF_SCOPE_OTHER_CHANNEL",
    });

    // Two real replies posted by the target run in the consultation DM, plus a notice and a deleted message.
    const part1 = `PART_ONE_SUBSTANCE: ${"X".repeat(9_000)}`;
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "agent", agentId: infra.id, runId: targetRun.id, hop: 1 },
      body: part1,
    });
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "agent", agentId: infra.id, runId: targetRun.id, hop: 1 },
      body: "INTERNAL_NOTICE_SHOULD_BE_IGNORED",
      meta: { notice: { kind: "consult_reply", text: "ignored" } },
    });
    const deleted = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "agent", agentId: infra.id, runId: targetRun.id, hop: 1 },
      body: "DELETED_MESSAGE_SHOULD_BE_IGNORED",
    });
    await f.db.update(schema.messages).set({ deletedAt: new Date() }).where(eq(schema.messages.id, deleted.id));

    const part2 = `PART_TWO_CLOSING: ${"Y".repeat(9_000)}`;
    const finalMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "agent", agentId: infra.id, runId: targetRun.id, hop: 1 },
      body: part2,
    });

    await f.db
      .update(schema.agentRuns)
      .set({ status: "done", replyMessageId: finalMsg.id })
      .where(eq(schema.agentRuns.id, targetRun.id));

    const [row] = await f.db
      .insert(schema.agentConsultations)
      .values({
        orgId: f.org.id,
        askerRunId: askerRun.id,
        askerAgentId: f.agent.id,
        targetAgentId: infra.id,
        channelId: dm.id,
        messageId: trigger.id,
        targetRunId: targetRun.id,
        waitId: `async:${trigger.id}`,
        chain: [f.agent.id],
        kind: "note",
        question: "Send the complete financial breakdown.",
        status: "open",
        expiresAt: new Date(Date.now() + 60_000),
      })
      .returning();
    if (!row) throw new Error("expected consultation row");

    const closed = await onConsultedRunFinished({ db: f.db, pubsub: f.pubsub }, targetRun, "done");
    expect(closed).toHaveLength(1);
    const answer = closed[0]?.answer ?? "";
    expect(answer).toContain("PART_ONE_SUBSTANCE:");
    expect(answer).toContain("PART_TWO_CLOSING:");
    expect(answer.indexOf("PART_ONE_SUBSTANCE:")).toBeLessThan(answer.indexOf("PART_TWO_CLOSING:"));
    expect(answer).not.toContain("OUT_OF_SCOPE_OTHER_CHANNEL");
    expect(answer).not.toContain("UNRELATED_OTHER_RUN_REPLY");
    expect(answer).not.toContain("INTERNAL_NOTICE_SHOULD_BE_IGNORED");
    expect(answer).not.toContain("DELETED_MESSAGE_SHOULD_BE_IGNORED");
    expect(answer.length).toBeLessThanOrEqual(16_000);
  });

  test("descriptive historical @mention in a person DM does not post a redundant clarification message after unreached", async () => {
    let devCalls = 0;
    const replyText = "The balance matches the same figure @ops reported on 30/12, verified directly in the ledger.";

    f = await setup({
      askAgent: true,
      judge: (kind) => {
        if (kind === "follow_through") return devCalls === 1 ? "continue" : "done";
        if (kind === "held_reply") return "held";
        return undefined;
      },
      reply: (): FakeReply => {
        devCalls++;
        if (devCalls === 1) return { chunks: [replyText] };
        return { chunks: ["The reference to @ops was historical only; no action needed."] };
      },
    });

    await addAgent(f, "Ops");
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, dm.id, {
      body: "Confirm the balance for Acme.",
    });
    await drainOutbox(f.db, f.handlers);

    // Turn 2 was told the turn-1 reply is already posted, and its no-op clarification was suppressed.
    expect(f.provider.calls).toHaveLength(2);
    const turn2 = f.provider.calls[1];
    if (!turn2) throw new Error("expected turn-2 request");
    expect(lastUserText(turn2.request)).toContain("Posted: they have read your reply above.");

    const dmMessages = await f.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.channelId, dm.id))
      .orderBy(asc(schema.messages.createdAt));
    const agentPosts = dmMessages.filter((m) => m.authorAgentId === f.agent.id);
    expect(agentPosts).toHaveLength(1);
    expect(agentPosts[0]?.body).toBe(replyText);

    // When the judge classifies a historical citation as done (as instructed by VERDICT_QUESTION), decideTurnEnd ends done.
    const decision = await decideTurnEnd({
      state: { count: 0 },
      kind: "agents_dm",
      executed: 1,
      bound: null,
      quiet: false,
      decided: null,
      unanswered: false,
      unreached: unreachedNote(["ops"], "this DM", false),
      judged: replyText,
      mission: false,
      wakesLater: async () => false,
      verdict: async () => "done",
    });
    expect(decision).toEqual({ outcome: "done", rule: "judged", verdict: "done" });
    expect(VERDICT_QUESTION.criteria.continue).toContain("citing someone as a past source");
  });
});
