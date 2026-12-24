import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PubSub } from "@agenteschat/adapters";
import { schema } from "@agenteschat/db";
import { CLI_RELEASES_EVENT, MACHINE_CONTROL_TOPIC } from "@agenteschat/engine";
import { CLI_PINS } from "@agenteschat/providers/cli-pins";
import { createLogger } from "../src/logger";
import { createOperatorApp } from "../src/operator/app";
import { createTestServer, type TestServer } from "./harness";

/** ADR 0327 through the operator API: the releases read, and a person's hold or promotion. */

const TOKEN = "operator-test-token-".padEnd(48, "x");
const READ = "operator-read-token-".padEnd(48, "x");
let pubsub: PubSub;
const CODEX_BUILDS = {
  "linux-x64": {
    url: "https://github.com/openai/codex/releases/download/rust-v9.1.0/codex-package-x86_64-unknown-linux-musl.tar.gz",
    hash: { algorithm: "sha256", value: "c".repeat(64) },
    archive: "tar.gz",
    executable: "bin/codex",
  },
};
const heard: unknown[] = [];

let t: TestServer;
let app: ReturnType<typeof createOperatorApp>;

beforeAll(async () => {
  t = await createTestServer({ env: { OPERATOR_API_TOKEN: TOKEN } });
  // The server's own: its machine hub hears a change and reads the releases again.
  pubsub = t.adapters.pubsub;
  app = createOperatorApp(
    { db: t.db, config: t.config, version: "test", log: createLogger("error"), pubsub },
    TOKEN,
    READ,
  );
  pubsub.subscribe(MACHINE_CONTROL_TOPIC, (event) => void heard.push(event));
  const at = new Date("2026-12-20T10:00:00Z");
  await t.db.insert(schema.cliReleases).values([
    {
      cli: "codex",
      version: "9.1.0",
      channel: "stable",
      builds: CODEX_BUILDS,
      foundAt: at,
      stateAt: at,
      confirmedAt: at,
    },
    { cli: "cursor", version: "9.2.0", channel: "stable", builds: {}, foundAt: at, stateAt: at },
    {
      cli: "codex",
      version: "9.0.0",
      channel: "stable",
      builds: CODEX_BUILDS,
      foundAt: at,
      state: "replaced",
      stateAt: at,
      confirmedAt: at,
    },
    // Went to every computer just now: watched for a rise, so its turns are counted.
    { cli: "opencode", version: "9.3.0", channel: "stable", builds: {}, state: "fleet", confirmedAt: at },
  ]);
});
afterAll(async () => {
  await t.close();
});

const put = (cli: string, version: string, state: string, token = TOKEN) =>
  app.request(`/api/operator/v1/clis/releases/${cli}/${version}/state`, {
    method: "PUT",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ state }),
  });

test("the read token lists the releases with the server's settings and the watched release's turns", async () => {
  const res = await app.request("/api/operator/v1/clis/releases", { headers: { authorization: `Bearer ${READ}` } });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { on: boolean; channel: string; releases: Record<string, unknown>[] };
  expect(body).toMatchObject({ on: true, channel: "stable" });
  expect(body).not.toHaveProperty("canaryOrgs");
  expect(body.releases.find((r) => r.cli === "opencode")).toMatchObject({
    state: "fleet",
    turns: { runs: 0, failed: 0, baseRuns: 0, baseFailed: 0 },
  });
  // Only the release every computer was last sent is counted, while it is watched.
  expect(body.releases.find((r) => r.version === "9.1.0")).toMatchObject({
    state: "canary",
    confirmedAt: "2026-12-20T10:00:00.000Z",
    turns: null,
  });
  expect(body.releases.find((r) => r.version === "9.0.0")).toMatchObject({ state: "replaced", turns: null });
  expect(body.releases.find((r) => r.cli === "cursor")).toMatchObject({ state: "canary", turns: null });
  expect((await put("codex", "9.1.0", "held", READ)).status).toBe(403);
});

test("a hold and a promotion change the release and tell every hub; an unconfirmed release can't go to every computer", async () => {
  heard.length = 0;
  const held = await put("codex", "9.1.0", "held");
  expect(held.status).toBe(200);
  expect(await held.json()).toMatchObject({ state: "held", reason: "held by an operator" });
  const fleet = await put("codex", "9.1.0", "fleet");
  expect(await fleet.json()).toMatchObject({ state: "fleet", reason: null });
  await Bun.sleep(0);
  expect(heard).toEqual([{ type: CLI_RELEASES_EVENT }, { type: CLI_RELEASES_EVENT }]);

  const unconfirmed = await put("cursor", "9.2.0", "fleet");
  expect(unconfirmed.status).toBe(409);
  expect(((await unconfirmed.json()) as { error: { code: string } }).error.code).toBe("unconfirmed");
  expect((await put("cursor", "9.9.9", "held")).status).toBe(404);
  expect((await put("cursor", "9.2.0", "canary")).status).toBe(400);
  // Held before its hash was confirmed: final, as the route says, and `fleet` stays refused.
  expect((await put("cursor", "9.2.0", "held")).status).toBe(200);
  expect((await put("cursor", "9.2.0", "fleet")).status).toBe(409);
});

test("the public pins: the code's own, or a newer release that went to every computer; never a canary's", async () => {
  const pins = async () => {
    const res = await t.app.request("/api/machines/cli-pins");
    expect(res.status).toBe(200);
    return ((await res.json()) as { pins: Record<string, { version: string; builds?: unknown }> }).pins;
  };
  await t.db.insert(schema.cliReleases).values({
    cli: "grok",
    version: "99.0.0",
    channel: "stable",
    builds: {},
    confirmedAt: new Date(),
  });
  const listed = await pins();
  expect(listed.grok?.version).toBe(CLI_PINS.grok.version);
  expect(listed.claude?.version).toBe(CLI_PINS.claude.version);
  // codex 9.1.0 went to every computer above.
  expect(listed.codex).toEqual({ version: "9.1.0", builds: CODEX_BUILDS });

  // Held after it went to every computer: no computer new is sent it (those that have it keep it, by their runner).
  expect((await put("codex", "9.1.0", "held")).status).toBe(200);
  await Bun.sleep(0);
  expect((await pins()).codex?.version).toBe(CLI_PINS.codex.version);
});
