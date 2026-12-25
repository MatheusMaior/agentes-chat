import { afterEach, beforeEach, expect, test } from "bun:test";
import { createFakeMillionSend } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import { AGENT_MAIL_RECEIVED_JOB, setAgentMailServer } from "@agenteschat/engine";
import { createTestServer, type TestServer } from "./harness";

/** What MillionSend tells of agents' own email (ADR 0333): only its signature lets a call in, and a job does the rest. */

let t: TestServer;
let ms: ReturnType<typeof createFakeMillionSend>;
beforeEach(async () => {
  ms = createFakeMillionSend();
  setAgentMailServer(ms.mail);
  t = await createTestServer();
});
afterEach(async () => {
  setAgentMailServer(null);
  await t.close();
});

const post = ({ headers, body }: { headers: Headers; body: string }) =>
  t.app.request("/api/webhooks/agent-mail", { method: "POST", headers, body });
const queued = () => t.db.select().from(schema.outbox).where(eq(schema.outbox.kind, AGENT_MAIL_RECEIVED_JOB));
const arrived = () =>
  ms.webhook("inbox.email.received", { inbox_id: crypto.randomUUID(), email_id: crypto.randomUUID() });

test("a signed call queues its email once, one it doesn't know is taken too", async () => {
  const hook = arrived();
  for (let i = 0; i < 2; i++) expect((await post(hook)).status).toBe(202);
  expect(await queued()).toHaveLength(1);
  expect((await post(ms.webhook("contact.created", { id: "c_1" }))).status).toBe(202);
  expect(await queued()).toHaveLength(1);
});

test("a bad signature is refused, before its body is read as anything", async () => {
  const hook = arrived();
  expect((await post({ ...hook, body: hook.body.replace("received", "recieved") })).status).toBe(401);
  expect((await post({ headers: new Headers({ "content-type": "application/json" }), body: "{" })).status).toBe(401);
  expect(await queued()).toEqual([]);
});

test("too large a body is refused", async () => {
  expect((await post(ms.webhook("inbox.email.received", { pad: "x".repeat(1_000_001) }))).status).toBe(413);
});

test("with the feature off there is no such address", async () => {
  setAgentMailServer(null);
  expect((await post(arrived())).status).toBe(404);
});
