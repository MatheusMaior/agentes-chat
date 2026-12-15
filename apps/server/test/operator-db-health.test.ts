import { afterAll, beforeAll, expect, test } from "bun:test";
import { sqlFingerprint } from "@agenteschat/db";
import { createLogger } from "../src/logger";
import { createOperatorApp } from "../src/operator/app";
import { createTestServer, type TestServer } from "./harness";

/** ADR 0056, the database's health: Postgres' statistics views, never a table's rows nor a statement's values. */

const TOKEN = "operator-test-token-".padEnd(48, "x");
const READ = "operator-read-token-".padEnd(48, "x");

let t: TestServer;
let app: ReturnType<typeof createOperatorApp>;

beforeAll(async () => {
  t = await createTestServer({ env: { OPERATOR_API_TOKEN: TOKEN } });
  app = createOperatorApp({ db: t.db, config: t.config, version: "test", log: createLogger("error") }, TOKEN, READ);
});
afterAll(async () => {
  await t.close();
});

test("the read-only token reads what the database is doing; the test database's one session is no client's, so nothing is listed", async () => {
  const res = await app.request("/api/operator/v1/db-health", { headers: { authorization: `Bearer ${READ}` } });
  expect(res.status).toBe(200);
  const body = (await res.json()) as Record<string, unknown>;
  expect(body).toEqual({
    at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
    sessions: [],
    locks: [],
    connections: [],
    replication: [],
  });
  expect((await app.request("/api/operator/v1/db-health")).status).toBe(401);
});

test("a statement's fingerprint keeps its words and names and takes every value out; a comment inside another gives none", () => {
  const statement = `/* plan@example.com */ SELECT "org_id", t1.x, $1::int FROM runs t1
    WHERE t1.email = 'plan@example.com' AND n > 4111 AND price = 9.75e2 -- fake-pass
      AND note = E'it\\'s zq8y' AND body = $tag$zq8y$tag$ AND raw = $$zq8y$$`;
  const fingerprint = sqlFingerprint(statement);
  expect(fingerprint).toBe(
    `SELECT "org_id", t1.x, $1::int FROM runs t1 WHERE t1.email = ? AND n > ? AND price = ? AND note = ? AND body = ? AND raw = ?`,
  );
  expect(sqlFingerprint(fingerprint ?? "")).toBe(fingerprint);
  expect(sqlFingerprint("select 1 /* outer /* inner */ zq8y */")).toBeNull();
});
