import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { RealtimeEvent } from "@agenteschat/adapters";
import { and, asc, eq, schema } from "@agenteschat/db";
import {
  addChannelMember,
  type CodeSuggestion,
  codeSessionOf,
  codeSuggestionOf,
  getMessage,
  insertMessage,
  keepCodeSuggestionHere,
  openCodeSuggestion,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

/**
 * A code session suggested in the chat (ADR 0215 §11): the person's two answers to a card already in a conversation,
 * "Abrir sessão" and "Fazer aqui". Agents no longer suggest one (its addendum of 2026-12-13).
 */

setDefaultTimeout(30_000);

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const ASK = "O botão de concluir não salva com o filtro ligado, consegue arrumar?";

/** Dev thinks on a computer (Claude Code), as an agent that programs does. */
async function programmer() {
  const [machine] = await f.db.insert(schema.machines).values({ orgId: f.org.id, name: "Mac" }).returning();
  await f.db
    .update(schema.agents)
    .set({ brain: "claude_code", machineId: machine?.id })
    .where(eq(schema.agents.id, f.agent.id));
}

/** A person's request in `channelId`, and Dev's run over it, at work. */
async function runOver(channelId: string) {
  const trigger = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId,
    author: { type: "person", userId: f.owner.id },
    body: ASK,
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: trigger.hop + 1,
      status: "running",
      startedAt: new Date(),
    })
    .returning();
  if (!run) throw new Error("no run");
  return { run, trigger };
}

describe("the person's answer", () => {
  /** Dev's reply in #general carrying a suggestion for Ana's (the owner's) request. */
  async function suggested() {
    await programmer();
    const { run, trigger } = await runOver(f.general.id);
    const suggestion: CodeSuggestion = {
      id: "s-1",
      agentId: f.agent.id,
      repo: "tarefas",
      title: "Tarefa feita volta ao recarregar",
      request: ASK,
      requestMessageId: trigger.id,
      askerId: f.owner.id,
      status: "pending",
    };
    const reply = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: run.id, hop: 1 },
      body: "Consigo: sugiro uma sessão para mexer numa cópia só dessa mudança.",
      meta: { codeSuggestion: suggestion },
    });
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, run.id));
    return { run, reply };
  }
  const notices = () =>
    f.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.channelId, f.general.id), eq(schema.messages.authorAgentId, f.agent.id)))
      .orderBy(asc(schema.messages.createdAt))
      .then((rows) =>
        rows.filter((m) => (m.meta as { notice?: { kind?: string } }).notice?.kind === "proposal_result"),
      );
  const cardOf = async (messageId: string) => codeSuggestionOf((await getMessage(f.db, f.org.id, messageId))?.meta);

  test("Fazer aqui: only who asked; the card says it, the agent goes on here; a second answer is refused", async () => {
    f = await setup();
    const { reply } = await suggested();
    const events: RealtimeEvent[] = f.listen(f.general.id);
    const other = await addMember(f.db, f.org.id, "member", "Bia");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: other.id });
    await expect(
      keepCodeSuggestionHere({ db: f.db, pubsub: f.pubsub }, other.id, f.org.id, reply.id),
    ).rejects.toMatchObject({ code: "code_session.suggestion_not_yours" });
    const runsBefore = (await f.db.select().from(schema.agentRuns)).length;
    const kept = await keepCodeSuggestionHere({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, reply.id);
    expect(kept).toMatchObject({ status: "here", by: f.owner.id });
    expect((await cardOf(reply.id))?.status).toBe("here");
    expect(events.some((e) => e.type === "code.suggestion")).toBe(true);
    // Told, and woken to do it here.
    const [told] = await notices();
    expect((told?.meta as { notice?: { text?: string } } | undefined)?.notice?.text).toContain("keep it here");
    expect((await f.db.select().from(schema.agentRuns)).length).toBe(runsBefore + 1);
    await expect(
      keepCodeSuggestionHere({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, reply.id),
    ).rejects.toMatchObject({ code: "code_session.suggestion_gone" });
  });

  test("Abrir sessão: their words start it, with the suggestion's title and the way back here", async () => {
    f = await setup();
    const { reply } = await suggested();
    const posted: string[] = [];
    const deps = {
      db: f.db,
      pubsub: f.pubsub,
      postRequest: async (_channelId: string, _rootId: string, text: string, meta?: Record<string, unknown>) => {
        posted.push(text);
        // Said once, where they typed it: here it orders nothing again.
        expect(meta).toEqual({ untyped: true });
      },
    };
    const session = await openCodeSuggestion(deps, f.owner.id, f.org.id, reply.id);
    expect(session.title).toBe("Tarefa feita volta ao recarregar");
    expect(session.repo).toBe("tarefas");
    expect(posted).toEqual([ASK]);
    expect(session.from).toMatchObject({ channelId: f.general.id, messageId: reply.id, kind: "channel" });
    const root = await getMessage(f.db, f.org.id, session.rootId);
    expect(codeSessionOf(root?.meta)?.from).toEqual({ channelId: f.general.id, messageId: reply.id, threadId: null });
    expect(await cardOf(reply.id)).toMatchObject({ status: "opened", sessionId: session.id, by: f.owner.id });
    // Told where the work went, without a run here.
    const [told] = await notices();
    expect((told?.meta as { notice?: { text?: string } } | undefined)?.notice?.text).toContain("in that session");
    await expect(openCodeSuggestion(deps, f.owner.id, f.org.id, reply.id)).rejects.toMatchObject({
      code: "code_session.suggestion_gone",
    });
  });

  test("a session that can't open leaves the suggestion waiting again", async () => {
    f = await setup();
    const { reply } = await suggested();
    // Its computer went away since it suggested.
    await f.db.update(schema.agents).set({ machineId: null }).where(eq(schema.agents.id, f.agent.id));
    const deps = { db: f.db, pubsub: f.pubsub, postRequest: async () => {} };
    await expect(openCodeSuggestion(deps, f.owner.id, f.org.id, reply.id)).rejects.toMatchObject({
      code: "code_session.no_computer",
    });
    expect((await cardOf(reply.id))?.status).toBe("pending");
  });
});
