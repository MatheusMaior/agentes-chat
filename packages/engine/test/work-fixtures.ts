import { eq, schema } from "@agenteschat/db";
import type { ModelRequest } from "@agenteschat/providers";
import { type AgentRun, moveToBackground, postPersonMessage } from "../src";
import type { Fixture } from "./fixtures";

export const lastText = (req: ModelRequest) => JSON.stringify(req.messages.at(-1)?.content ?? "");

export const workIdOf = (req: ModelRequest) => /work_id ([0-9a-f-]{36})/.exec(JSON.stringify(req.system))?.[1] ?? "";

/** A work run's transcript, for a run ended by hand: what Continuar goes on from. */
export const TRANSCRIPT: Record<string, unknown> = {
  system: [],
  messages: [
    { role: "user", content: [{ type: "text", text: "roda a migração" }] },
    { role: "assistant", content: [{ type: "text", text: "Migrando." }] },
  ],
  postedUpTo: 0,
  postedCount: 0,
};

/** A person's messages, the runs and works they start and how a work ends, over the test's own fixture. */
export function workHelpers(fixture: () => Fixture) {
  const deps = () => ({ db: fixture().db, pubsub: fixture().pubsub });

  const ask = (body: string, threadId?: string, userId = fixture().owner.id, channelId = fixture().general.id) =>
    postPersonMessage(deps(), userId, fixture().org.id, channelId, { body, ...(threadId ? { threadId } : {}) });

  const runs = () => fixture().db.select().from(schema.agentRuns).orderBy(schema.agentRuns.createdAt);

  const works = () => fixture().db.select().from(schema.agentWorks).orderBy(schema.agentWorks.createdAt);

  const messages = () => fixture().db.select().from(schema.messages).orderBy(schema.messages.createdAt);

  /** A run that started on `body` and is working now (its job not run: the test drives it). */
  async function working(
    body: string,
    threadId?: string,
    channelId?: string,
    userId = fixture().owner.id,
  ): Promise<AgentRun> {
    const before = new Set((await runs()).map((r) => r.id));
    await ask(body, threadId, userId, channelId);
    const run = (await runs()).find((r) => !before.has(r.id));
    if (!run) throw new Error("no run started");
    const [moved] = await fixture()
      .db.update(schema.agentRuns)
      .set({ status: "running", startedAt: new Date(), heartbeatAt: new Date() })
      .where(eq(schema.agentRuns.id, run.id))
      .returning();
    return moved as AgentRun;
  }

  async function moved(run: AgentRun, extra: Partial<Parameters<typeof moveToBackground>[2]> = {}) {
    const out = await moveToBackground(deps(), run.id, {
      how: "agent",
      title: "Migrar a cobrança",
      say: "Vou cuidar disso.",
      ...extra,
    });
    if (!out) throw new Error("not moved");
    return out;
  }

  const replyHere = (replyTo: string, body: string, userId = fixture().owner.id, channelId = fixture().general.id) =>
    postPersonMessage(deps(), userId, fixture().org.id, channelId, { body, replyTo });

  const runById = async (id: string) => (await runs()).find((r) => r.id === id);

  const finishRun = async (id: string, set: Partial<AgentRun> = {}) =>
    (
      await fixture()
        .db.update(schema.agentRuns)
        .set({ status: "done", ...set })
        .where(eq(schema.agentRuns.id, id))
        .returning()
    )[0] as AgentRun;

  return { deps, ask, runs, works, messages, working, moved, replyHere, runById, finishRun };
}
