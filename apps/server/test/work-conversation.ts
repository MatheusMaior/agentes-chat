/** A disposable workspace. Script the model, leaving routing, tools, jobs and delivery to the server. */
import assert from "node:assert/strict";
import { and, eq, ne, schema } from "@agenteschat/db";
import { grantScopes, type ToolSource } from "@agenteschat/engine";
import type { FakeReply as Answer } from "@agenteschat/providers/testing";
import { browser, createTestServer, seedOrg, signUp } from "./harness";

export const tool = (name: string, input: Record<string, unknown>): Answer => ({
  chunks: [],
  toolUses: [{ name, input }],
});
export const say = (text: string): Answer => ({ chunks: [text] });
export const begin = (title: string) =>
  tool("work_in_background", { title, say: `Vou preparar ${title.toLowerCase()}.` });
export const progress = (text: string) => tool("post_update", { text });
export const ask = (question: string, choices: string[]) =>
  tool("ask_user", {
    question,
    ...(choices.length ? { choices } : {}),
    why: "Preciso confirmar a sua preferência antes de finalizar este material.",
  });
export const choose = (title: string, question: string, labels: string[]) =>
  tool("ask_choices", {
    title,
    questions: [{ question, options: labels.map((label) => ({ label })) }],
  });

export const calculator = () =>
  tool("show_block", {
    title: "Simulador de preço",
    spec: {
      data: { custo: 40 },
      compute: { margem: "(preco - custo) / preco * 100" },
      parts: [
        { type: "slider", name: "preco", label: "Preço", min: 50, max: 200, step: 10, value: 100, format: "brl" },
        { type: "stat", label: "Margem", value: "margem", format: "pct" },
      ],
      send: { label: "Usar este preço", text: "Usar {preco:brl}." },
    },
  });

export const publish = () =>
  tool("github_merge_pr", { pr: 42, why: "Publique a revisão somente depois da confirmação." });

export async function workConversation(origin: string, webDir?: string) {
  const queue: Answer[] = [];
  const unexpected: string[] = [];
  const drafts = new Set<string>();
  const coverage = new Map<string, string>();
  const executed: number[] = [];
  const github: ToolSource = {
    name: "test-github",
    tools: async () => [
      {
        name: "github_merge_pr",
        description: "Merge a pull request",
        scope: "github:pr.merge",
        inputSchema: { type: "object", properties: { pr: { type: "integer" } }, required: ["pr"] },
        describe: (i) => ({ title: `Publicar revisão #${i.pr}` }),
        execute: async (input) => {
          executed.push(Number(input.pr));
          return { content: "merged" };
        },
      },
    ],
  };
  const t = await createTestServer({
    toolSources: [github],
    webDir,
    signedBlobs: false,
    env: { PUBLIC_URL: origin },
    reply(request) {
      // Credential checks, titles and summaries do not take an agent turn.
      if (!request.tools?.length || request.outputSchema) return say("Revisão de materiais");
      const turn = queue.shift();
      if (!turn) unexpected.push(JSON.stringify(request.messages.at(-1)?.content).slice(0, 180));
      return turn ?? say("Resposta inesperada.");
    },
    judge(kind, id, state) {
      if (kind === "work_report_coverage") {
        const requests = state.requests as Record<string, string>;
        return coverage.get(requests[id] ?? "") === state.report ? 1 : 0;
      }
      if (kind === "follow_through" && id === "verdict") return drafts.has(String(state.reply)) ? "continue" : "done";
    },
  });
  try {
    const owner = browser(t, origin);
    await signUp(owner, "bia@example.com");
    const { orgId, channelId, agentId } = await seedOrg(owner);
    await grantScopes(t.db, orgId, agentId, [{ connectionId: null, scope: "github:pr.merge" }]);
    const api = (path: string, options?: Parameters<typeof owner>[1]) =>
      owner(`/api/app/organizations/${orgId}${path}`, options);
    async function read<T>(path: string, options?: Parameters<typeof owner>[1]) {
      const res = await api(path, options);
      if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
      return (await res.json()) as T;
    }
    const dm = await read<{ channelId: string }>("/dms", { json: { agentId } });
    await read("/onboarding", { method: "PATCH", json: { finished: true } });
    for (const id of [dm.channelId, channelId]) assert((await api(`/channels/${id}/read`, { json: {} })).ok);
    const rows = (id: string) =>
      t.db
        .select()
        .from(schema.messages)
        .where(and(eq(schema.messages.orgId, orgId), eq(schema.messages.channelId, id)))
        .orderBy(schema.messages.createdAt, schema.messages.id);
    const jobs = () => t.db.select().from(schema.agentWorks).where(eq(schema.agentWorks.orgId, orgId));
    // Most threads are implicit. Only a title, a lifecycle change or a context range needs its own row.
    const threadRoots = async (id: string) => {
      const roots = new Set<string>();
      for (const m of await rows(id)) if (m.threadId) roots.add(m.threadId);
      const state = await t.db
        .select({ root: schema.threads.rootMessageId })
        .from(schema.threads)
        .where(and(eq(schema.threads.orgId, orgId), eq(schema.threads.channelId, id)));
      for (const row of state) roots.add(row.root);
      return [...roots].sort();
    };
    const send = (id: string, body: string, threadId?: string) =>
      read<{ id: string }>(`/channels/${id}/messages`, {
        json: { body, ...(threadId ? { threadId } : {}) },
      });
    // Recreate the old worker's stored addresses without changing the report or any other historical messages.
    const legacyUpdates = async (work: { id: string; anchorMessageId: string }, artifactId: string) => {
      await t.db
        .update(schema.agentWorks)
        .set({ ownThread: true })
        .where(and(eq(schema.agentWorks.orgId, orgId), eq(schema.agentWorks.id, work.id)));
      await t.db
        .update(schema.artifacts)
        .set({ threadId: work.anchorMessageId })
        .where(and(eq(schema.artifacts.orgId, orgId), eq(schema.artifacts.id, artifactId)));
    };
    const script = (...answers: Answer[]) => {
      queue.push(...answers);
    };
    let draining: number | null = null;
    const drain = async () => {
      draining = Date.now();
      await t.drain().finally(() => {
        draining = null;
      });
      assert.deepEqual(unexpected, [], "an extra agent turn ran");
      assert.equal(queue.length, 0, `missing model call for ${JSON.stringify(queue[0])}`);
    };
    /** What the server was doing, for the report of a step that never ended. */
    const state = async () => {
      const held = async () => ({
        runs: await t.db
          .select({ status: schema.agentRuns.status, error: schema.agentRuns.error, since: schema.agentRuns.createdAt })
          .from(schema.agentRuns)
          .where(eq(schema.agentRuns.orgId, orgId)),
        works: (await jobs()).map(({ title, status }) => ({ title, status })),
        queued: await t.db
          .select({
            kind: schema.outbox.kind,
            status: schema.outbox.status,
            attempts: schema.outbox.attempts,
            due: schema.outbox.nextAttemptAt,
            error: schema.outbox.lastError,
          })
          .from(schema.outbox)
          .where(ne(schema.outbox.status, "done")),
      });
      return {
        drainingForMs: draining && Date.now() - draining,
        modelAnswersLeft: queue.length,
        unexpected,
        // One connection: a transaction that never ends holds these reads too.
        ...(await Promise.race([held(), Bun.sleep(3000).then(() => ({ database: "no answer in 3 s" }))])),
      };
    };
    return {
      t,
      state,
      owner,
      executed,
      cookie: owner.cookie(),
      orgId,
      channelId,
      agentId,
      dm: dm.channelId,
      api,
      read,
      rows,
      legacyUpdates,
      jobs,
      threadRoots,
      send,
      script,
      drain,
      drafts,
      coverage,
      remaining: () => queue.length,
    };
  } catch (error) {
    await t.close();
    throw error;
  }
}
