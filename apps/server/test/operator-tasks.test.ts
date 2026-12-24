import { afterAll, beforeAll, expect, test } from "bun:test";
import { schema } from "@agenteschat/db";
import { createLogger } from "../src/logger";
import { createOperatorApp } from "../src/operator/app";
import { createTestServer, type TestServer } from "./harness";

/** A workspace's background tasks for the operator (`GET /orgs/{orgId}/tasks`): facts only, never what they said. */

const TOKEN = "operator-test-token-".padEnd(48, "x");
const READ = "operator-read-token-".padEnd(48, "x");
const UNKNOWN = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";

let t: TestServer;
let get: (path: string) => Promise<Response>;
let org: string;
let agent: string;
let other: string;
let machine: string;
let channel: string;
let thread: string;
const ids = { first: "", second: "", shell: "", theirs: "" };

const at = (minute: number) => new Date(Date.UTC(2026, 9, 5, 9, minute));

beforeAll(async () => {
  t = await createTestServer({ env: { OPERATOR_API_TOKEN: TOKEN } });
  const app = createOperatorApp(
    { db: t.db, config: t.config, version: "test", log: createLogger("error") },
    TOKEN,
    READ,
  );
  get = async (path) => app.request(`/api/operator/v1${path}`, { headers: { authorization: `Bearer ${READ}` } });
  const [made] = await t.db.insert(schema.organizations).values({ name: "Ada Labs" }).returning();
  org = made?.id ?? "";
  const agents = await t.db
    .insert(schema.agents)
    .values([
      { orgId: org, name: "Dev", handle: "dev", model: "x" },
      { orgId: org, name: "Ops", handle: "ops", model: "x" },
    ])
    .returning({ id: schema.agents.id });
  [agent, other] = agents.map((a) => a.id) as [string, string];
  const [box] = await t.db
    .insert(schema.machines)
    .values({ orgId: org, kind: "managed", name: "Box", tokenHash: "hash" })
    .returning({ id: schema.machines.id });
  machine = box?.id ?? "";
  const [room] = await t.db
    .insert(schema.channels)
    .values({ orgId: org, name: "general" })
    .returning({ id: schema.channels.id });
  channel = room?.id ?? "";
  thread = crypto.randomUUID();
  const task = async (
    name: keyof typeof ids,
    values: Partial<typeof schema.machineTasks.$inferInsert> & { executor: string },
  ) => {
    const [row] = await t.db
      .insert(schema.machineTasks)
      .values({ orgId: org, agentId: agent, machineId: machine, channelId: channel, title: "Fix the build", ...values })
      .returning({ id: schema.machineTasks.id });
    ids[name] = row?.id ?? "";
  };
  // The conversation's first Claude Code task starts its session; the next one in that thread goes on with it.
  await task("first", {
    executor: "claude",
    sessionId: thread,
    threadRootId: thread,
    prompt: "Look at the failing build",
    result: "Found it: a missing import.",
    status: "done",
    exitCode: 0,
    seconds: 95,
    startedAt: at(0),
    endedAt: at(2),
    createdAt: at(0),
  });
  await task("second", {
    executor: "claude",
    sessionId: thread,
    threadRootId: thread,
    prompt: "Now fix it",
    status: "failed",
    exitCode: 1,
    startedAt: at(10),
    endedAt: at(13),
    createdAt: at(10),
  });
  await task("shell", {
    executor: "shell",
    command: "npm run dev",
    status: "interrupted",
    signal: "SIGTERM",
    startedAt: at(20),
    createdAt: at(20),
  });
  await task("theirs", { agentId: other, executor: "codex", sessionId: thread, status: "queued", createdAt: at(30) });
});

afterAll(() => t.close());

test("newest first, each task's facts: how it ran, how it ended, and whether it went on with an earlier session", async () => {
  const res = await get(`/orgs/${org}/tasks`);
  expect(res.status).toBe(200);
  const text = await res.text();
  for (const words of ["Fix the build", "failing build", "missing import", "Now fix it", "npm run dev"]) {
    expect(text).not.toContain(words);
  }
  const fact = { agentId: agent, machineId: machine, runId: null, missionId: null, channelId: channel };
  expect(JSON.parse(text)).toEqual({
    tasks: [
      {
        ...fact,
        id: ids.theirs,
        agentId: other,
        threadRootId: null,
        executor: "codex",
        status: "queued",
        exitCode: null,
        signal: null,
        seconds: null,
        // Another agent's session under the same id is not this one's.
        session: "cold",
        resumedFromId: null,
        resumeCount: 0,
        resultChars: null,
        createdAt: at(30).toISOString(),
        startedAt: null,
        endedAt: null,
      },
      {
        ...fact,
        id: ids.shell,
        threadRootId: null,
        executor: "shell",
        status: "interrupted",
        exitCode: null,
        signal: "SIGTERM",
        seconds: null,
        session: null,
        resumedFromId: null,
        resumeCount: 0,
        resultChars: null,
        createdAt: at(20).toISOString(),
        startedAt: at(20).toISOString(),
        endedAt: null,
      },
      {
        ...fact,
        id: ids.second,
        threadRootId: thread,
        executor: "claude",
        status: "failed",
        exitCode: 1,
        signal: null,
        seconds: 180,
        session: "resumed",
        resumedFromId: null,
        resumeCount: 0,
        resultChars: null,
        createdAt: at(10).toISOString(),
        startedAt: at(10).toISOString(),
        endedAt: at(13).toISOString(),
      },
      {
        ...fact,
        id: ids.first,
        threadRootId: thread,
        executor: "claude",
        status: "done",
        exitCode: 0,
        signal: null,
        seconds: 95,
        session: "cold",
        resumedFromId: null,
        resumeCount: 0,
        resultChars: "Found it: a missing import.".length,
        createdAt: at(0).toISOString(),
        startedAt: at(0).toISOString(),
        endedAt: at(2).toISOString(),
      },
    ],
    next: null,
  });
});

test("by agent and from a time, in pages; an unknown workspace is a 404", async () => {
  const mine = (await (await get(`/orgs/${org}/tasks?agentId=${agent}&from=${at(5).toISOString()}`)).json()) as {
    tasks: { id: string }[];
  };
  expect(mine.tasks.map((task) => task.id)).toEqual([ids.shell, ids.second]);
  const first = (await (await get(`/orgs/${org}/tasks?limit=3`)).json()) as { tasks: { id: string }[]; next: string };
  expect(first.tasks.map((task) => task.id)).toEqual([ids.theirs, ids.shell, ids.second]);
  const rest = (await (await get(`/orgs/${org}/tasks?limit=3&cursor=${first.next}`)).json()) as {
    tasks: { id: string }[];
    next: string | null;
  };
  expect(rest).toEqual({ tasks: [expect.objectContaining({ id: ids.first })], next: null });
  expect((await get(`/orgs/${UNKNOWN}/tasks`)).status).toBe(404);
  expect((await get(`/orgs/${org}/tasks?agentId=nope`)).status).toBe(400);
});
