import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  ConflictError,
  continuedTranscript,
  continueRun,
  drainOutbox,
  postPersonMessage,
  type ToolSource,
  type Transcript,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/**
 * No count of model calls ends a run (ADR 0015 addendum of 2026-12-20): a run goes on while it makes progress, with
 * no wrap-up note and no limit line. A reply an older run ended with at its step limit is a past line: Continuar
 * doesn't go on from it.
 */

setDefaultTimeout(120_000);

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const deps = () => ({ db: f.db, pubsub: f.pubsub });
const ask = (body: string) => postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body });
const runs = () => f.db.select().from(schema.agentRuns).orderBy(schema.agentRuns.createdAt, schema.agentRuns.id);
const agentMessages = async (runId: string) =>
  (await f.db.select().from(schema.messages)).filter((m) => m.agentRunId === runId);

/** Pages of a long report, each with something new on it. */
function reportTools(): ToolSource {
  return {
    name: "report",
    tools: async () => [
      {
        name: "read_page",
        description: "Read a page of the report",
        scope: "context:read",
        inputSchema: { type: "object", properties: { page: { type: "number" } } },
        execute: async (args) => ({ content: `Page ${String(args.page)}: ${Number(args.page) * 7} new rows.` }),
      },
    ],
  };
}

test("a run that keeps finding something new goes on past 200 model calls, then answers in its own words", async () => {
  const pages = 205;
  f = await setup({
    toolSources: [reportTools()],
    reply: (_req, n) =>
      n <= pages
        ? { chunks: [], toolUses: [{ name: "read_page", input: { page: n } }] }
        : { chunks: ["Li o relatório inteiro: 205 páginas."] },
  });
  await ask("@dev lê o relatório inteiro");
  await drainOutbox(f.db, f.handlers, { maxBatches: 2000 });
  const [run] = await runs();
  expect(run).toMatchObject({ status: "done", error: null, turns: pages + 1 });
  const said = JSON.stringify(f.provider.calls.map((c) => c.request.messages.at(-1)?.content ?? ""));
  expect(said).not.toContain("limit of steps");
  const posted = await agentMessages(run?.id ?? "");
  expect(posted.map((m) => m.body)).toEqual(["Li o relatório inteiro: 205 páginas."]);
  expect(posted[0]?.meta.stepLimit).toBeUndefined();
  expect(posted[0]?.meta.bodyCode).toBeUndefined();
}, 300_000);

test("an older reply at its step limit is a past line: Continuar doesn't go on from it", async () => {
  f = await setup({ reply: () => ({ chunks: ["I ran out of steps before finishing."] }) });
  await ask("@dev revisa os PRs");
  await drainOutbox(f.db, f.handlers);
  const [run] = await runs();
  const [reply] = await agentMessages(run?.id ?? "");
  await f.db
    .update(schema.messages)
    .set({ meta: { bodyCode: "step_limit", stepLimit: {} } })
    .where(eq(schema.messages.id, reply?.id ?? ""));
  await expect(continueRun(deps(), f.owner.id, f.org.id, run?.id ?? "")).rejects.toMatchObject({
    code: "run.not_continuable",
  });
});

test("a run that ended done can't be continued", async () => {
  f = await setup({ reply: () => ({ chunks: ["Feito."] }) });
  await ask("@dev oi");
  await drainOutbox(f.db, f.handlers);
  const [run] = await runs();
  expect(run?.status).toBe("done");
  await expect(continueRun(deps(), f.owner.id, f.org.id, run?.id ?? "")).rejects.toBeInstanceOf(ConflictError);
});

test("Continuar keeps the tools and the model the run chose: the same request, so its thinking blocks stay valid", () => {
  const stopped: Transcript = {
    system: [{ text: "You are Dev." }],
    messages: [{ role: "assistant", content: [{ type: "text", text: "Vi 3 PRs." }] }],
    toolGroups: ["drive"],
    autoModel: { tier: "small", effort: "low", reason: "simple", source: "judge" },
    postedUpTo: 1,
    postedCount: 1,
    deltaSeq: 4,
  };
  const next = continuedTranscript(stopped, "[ana asked you to continue from where you stopped.]");
  expect(next.toolGroups).toEqual(["drive"]);
  expect(next.autoModel).toEqual(stopped.autoModel);
});
