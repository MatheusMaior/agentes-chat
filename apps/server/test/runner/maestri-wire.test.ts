import { afterEach, expect, setSystemTime, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  MACHINE_PROTOCOL_VERSION,
  MAESTRI_PROTOCOL,
  type MachineRequest,
  parseServerFrame,
} from "@agenteschat/adapters/machine-protocol";
import { describeRequest, type HandlerContext, handleRequest } from "../../runner/handlers";
import { removeMaestriPairings } from "../../runner/maestri";
import { wireHost, wireRequest } from "../../runner/maestri-wire";
import { errorCode, removeDirs, tempDir } from "./helpers";
import { capabilities } from "./maestri-wire-fixture";

const agent = { id: Bun.randomUUIDv7(), handle: "dev" };
const machineId = Bun.randomUUIDv7();
const pairingId = Bun.randomUUIDv7();
const projectId = Bun.randomUUIDv7();
const code = "048219";
const token = "9b".repeat(32);
type Request = Extract<MachineRequest, { op: "maestri" }>;
const scope = { signal: new AbortController().signal, output: () => {} };
const lookup: Request = { op: "maestri", pairingId, agent, action: { kind: "projects" } };
const pair = (port: number, securityKey?: string): Request => ({
  op: "maestri",
  pairingId,
  action: { kind: "pair", port, code, securityKey },
});
const dirs: string[] = [];
const servers: { stop(force: boolean): unknown }[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop(true);
  removeDirs(dirs);
});

function computer() {
  const home = tempDir("maestri-");
  dirs.push(home);
  const ctx: HandlerContext = { workspaceReal: home, token: "machine", maestri: { home, machineId }, exec: true };
  return { home, ctx, run: (req: Request) => handleRequest(ctx, req, scope) };
}

test("only a numeric Tailscale address with a verified security key or loopback can receive a Wire code", () => {
  expect(wireHost({ port: 7434 })).toMatchObject({ host: "127.0.0.1" });
  const securityKey = Array(32).fill("AB").join(":");
  expect(wireHost({ host: "100.69.0.1", securityKey, port: 7434 })).toEqual({
    host: "100.69.0.1",
    port: 7434,
    pin: "ab".repeat(32),
  });
  for (const host of [
    "100.100.100.200",
    "100.63.255.255",
    "100.128.0.0",
    "100.67.000.1",
    "127.0.0.2",
    "localhost",
    "x.ts.net",
    "100.68.0.1/api",
    "https://127.0.0.1",
    "::1",
    "192.168.0.1",
    "169.254.169.254",
    "1.1.1.1",
    "100.64.0.1\n",
  ]) {
    expect(wireHost({ host, port: 7434, securityKey })).toBeUndefined();
  }
  for (const key of [undefined, "", securityKey.slice(0, -1)])
    expect(wireHost({ host: "100.64.0.1", port: 7434, securityKey: key })).toBeUndefined();
  for (const port of [0, -1, 65536, 1.5, "443"]) expect(wireHost({ port })).toBeUndefined();
});

test("invalid Wire paths are rejected before certificate discovery", async () => {
  const peer = { host: "127.0.0.1", port: 7434, pin: "aa".repeat(32) };
  const signal = AbortSignal.abort();
  for (const route of [
    "/api/../pair",
    "/api/./info",
    "/api/%2e%2E/pair",
    "/api/.%2e/pair",
    "/api/%252e%252e/pair",
    "/api/info%2f..%2fpair",
    "/api//info",
    "/api/info?floor=ground&floor=other",
    "/pair",
  ]) {
    await expect(wireRequest(peer, signal, "POST", route, {}, token)).rejects.toMatchObject({ status: 400 });
  }
});

test("machine protocol carries narrow actions, logs no pairing details, and guards paused or shared computers", async () => {
  const { ctx, run } = computer();
  expect(MAESTRI_PROTOCOL).toBe(121);
  expect(MACHINE_PROTOCOL_VERSION).toBeGreaterThanOrEqual(MAESTRI_PROTOCOL);
  const frame = { type: "request" as const, id: "pair", ...pair(7434) };
  expect(parseServerFrame(JSON.stringify(frame))).toEqual(frame);
  expect(describeRequest(frame)).toBe("maestri");
  expect(
    describeRequest({
      ...lookup,
      action: { kind: "start", prompt: "private", title: "secret", projectId, requestId: pairingId },
    }),
  ).toBe("[dev] maestri");
  expect(await run({ ...lookup, agent: undefined })).toEqual({ ok: false, reason: "failed" });
  expect(await run({ ...pair(7434), agent })).toEqual({ ok: false, reason: "failed" });
  expect(await run({ ...lookup, pairingId: "../escape" })).toEqual({ ok: false, reason: "failed" });
  ctx.systemMode = () => true;
  expect(await run(lookup)).toEqual({ ok: false, reason: "unsupported" });
  ctx.systemMode = () => false;
  ctx.paused = () => true;
  expect(await errorCode(() => run(pair(7434)))).toBe("paused");
  ctx.paused = () => false;
  ctx.exec = false;
  expect(await errorCode(() => run(lookup))).toBe("exec_disabled");
  expect(await run({ op: "maestri", pairingId, action: { kind: "forget" } })).toEqual({ ok: true });
});

/** The test key is fresh for each fake Wire service and never leaves the temp directory. */
function fixture() {
  const { home, ctx, run } = computer();
  const key = path.join(home, "key.pem");
  const cert = path.join(home, "cert.pem");
  const made = spawnSync("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-subj",
    "/CN=localhost",
    "-keyout",
    key,
    "-out",
    cert,
    "-days",
    "1",
  ]);
  expect(made.status).toBe(0);
  const pin = createHash("sha256")
    .update(new X509Certificate(readFileSync(cert)).publicKey.export({ type: "spki", format: "der" }))
    .digest("hex");
  const calls: { path: string; auth: string | null; body: unknown }[] = [];
  const status = { pair: 200, read: 200, role: "owner", protocolVersion: 1, echo: false };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: { key: Bun.file(key), cert: Bun.file(cert) },
    async fetch(req) {
      const url = new URL(req.url);
      const auth = req.headers.get("authorization");
      const body = req.method === "GET" ? null : await req.json();
      calls.push({ path: url.pathname, auth, body });
      const json = (value: unknown, code = 200) =>
        Response.json(value, { status: code, headers: { connection: "close", location: "https://example.com" } });
      if (url.pathname === "/api/info")
        return json({
          protocolVersion: status.protocolVersion,
          capabilities: auth ? capabilities : ["pairingCodes"],
          ...(auth && { role: status.role || undefined }),
        });
      if (url.pathname === "/pair") return json({ protocolVersion: 1, role: status.role, token }, status.pair);
      if (url.pathname === `/api/workspaces/${projectId}/feed`) return json({ floor: url.searchParams.get("floor") });
      if (url.pathname === "/api/workspaces" && auth === `Bearer ${token}`)
        return json(
          { workspaces: [{ id: projectId, name: status.echo ? token : "Shop" }], private: token },
          status.read,
        );
      return json({ token }, 401);
    },
  });
  servers.push(server);
  const file = path.join(home, `maestri-${machineId}`, `${pairingId}.json`);
  return { ctx, run, pin, calls, status, file, port: server.port as number };
}

const withTLS = test.skipIf(!Bun.which("openssl"));
test.skipIf(!Bun.which("openssl") || !Bun.which("node"))(
  "the Node runner checks the pin before sending any HTTP data",
  async () => {
    const { ctx, port, pin, calls } = fixture();
    const build = await Bun.build({
      entrypoints: [path.resolve(import.meta.dir, "../../runner/maestri-wire.ts")],
      target: "node",
      outdir: ctx.workspaceReal,
      naming: "[name].mjs",
    });
    expect(build.success).toBe(true);
    const script = `
    import assert from "node:assert/strict";
    import { wireRequest } from "./maestri-wire.mjs";
    const peer = { host: "127.0.0.1", port: ${port}, pin: "${pin}" };
    const get = host => wireRequest(host, AbortSignal.timeout(5000), "GET", "/api/info");
    await assert.rejects(get({ ...peer, pin: "00".repeat(32) }), { status: 495 });
    assert.equal((await get(peer)).protocolVersion, 1);
  `;
    const node = Bun.spawn(["node", "--input-type=module", "-e", script], {
      cwd: ctx.workspaceReal,
      stderr: "inherit",
    });
    expect(await node.exited).toBe(0);
    expect(calls).toHaveLength(1);
  },
);

withTLS("Wire preserves the feed's ground and UUID floor selectors", async () => {
  const { port, pin } = fixture();
  const peer = { host: "127.0.0.1", port, pin };
  for (const floor of ["ground", Bun.randomUUIDv7()]) {
    const route = `/api/workspaces/${projectId}/feed?floor=${floor}`;
    expect(await wireRequest(peer, scope.signal, "GET", route, undefined, token)).toEqual({ floor });
  }
});

withTLS("a valid pin does not authorize an expired or not-yet-valid certificate", async () => {
  const { run, port, pin, calls } = fixture();
  const now = Date.now();
  try {
    for (const offset of [-2, 2]) {
      setSystemTime(new Date(now + offset * 86_400_000));
      expect(await run(pair(port, pin))).toEqual({ ok: false, reason: "untrusted" });
    }
  } finally {
    setSystemTime();
  }
  expect(calls).toHaveLength(0);
});

withTLS("every HTTP socket validates the discovered certificate before sending a code or token", async () => {
  const first = fixture();
  const replacement = fixture();
  const peer = wireHost({ port: first.port });
  if (!peer) throw new Error("Missing test peer");
  await wireRequest(peer, scope.signal, "GET", "/api/info");
  expect(peer.pin).toBe(first.pin);
  // Simulate a different server taking over after discovery, within the same pairing action.
  peer.port = replacement.port;
  await expect(wireRequest(peer, scope.signal, "POST", "/pair", { code })).rejects.toMatchObject({ status: 495 });
  await expect(wireRequest(peer, scope.signal, "GET", "/api/info", undefined, token)).rejects.toMatchObject({
    status: 495,
  });
  expect(first.calls).toHaveLength(1);
  expect(replacement.calls).toHaveLength(0);
});

withTLS("real TLS pairs once on loopback, pins before authorizing, and removes only the requested link", async () => {
  const { ctx, run, calls, file, pin, port, status } = fixture();
  expect(await run(pair(port))).toEqual({ ok: true });
  expect(calls).toEqual([
    { path: "/api/info", auth: null, body: null },
    { path: "/pair", auth: null, body: { code, deviceName: "agentes.chat", deviceIdentifier: pairingId } },
    { path: "/api/info", auth: `Bearer ${token}`, body: null },
  ]);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ host: "127.0.0.1", port, token, securityKey: pin });
  if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(await run(pair(port))).toEqual({ ok: false, reason: "failed" });
  expect(await run({ ...lookup, pairingId: Bun.randomUUIDv7() })).toEqual({ ok: false, reason: "revoked" });
  expect(calls).toHaveLength(3);
  expect(await run(lookup)).toEqual({ ok: true, projects: [{ id: projectId, name: "Shop" }] });
  expect(calls.at(-1)).toMatchObject({ path: "/api/workspaces", auth: `Bearer ${token}` });
  status.role = "guest";
  expect(await run(lookup)).toEqual({ ok: false, reason: "read_only" });
  status.role = "";
  expect(await run(lookup)).toEqual({ ok: false, reason: "revoked" });
  status.role = "owner";
  status.read = 302;
  expect(await run(lookup)).toEqual({ ok: false, reason: "failed" });
  status.read = 401;
  expect(await run(lookup)).toEqual({ ok: false, reason: "revoked" });
  status.read = 200;
  status.echo = true;
  expect(JSON.stringify(await run(lookup))).not.toContain(token);
  const other = Bun.randomUUIDv7();
  expect(await run({ ...pair(port, pin), pairingId: other })).toEqual({ ok: true });
  expect(await run({ op: "maestri", pairingId, action: { kind: "forget" } })).toEqual({ ok: true });
  expect(await run(lookup)).toEqual({ ok: false, reason: "revoked" });
  status.echo = false;
  expect(await run({ ...lookup, pairingId: other })).toMatchObject({ ok: true });
  removeMaestriPairings({ home: ctx.workspaceReal, machineId });
  expect(await run({ ...lookup, pairingId: other })).toEqual({ ok: false, reason: "revoked" });
});

withTLS("a wrong or changed TLS key sends nothing, a failed authorization never stores a token", async () => {
  const { run, calls, status, file, port } = fixture();
  const wrong = "00".repeat(32);
  expect(await run(pair(port, wrong))).toEqual({ ok: false, reason: "untrusted" });
  expect(calls).toHaveLength(0);
  status.protocolVersion = 2;
  expect(await run(pair(port))).toEqual({ ok: false, reason: "unsupported" });
  expect(calls.map((c) => c.path)).toEqual(["/api/info"]);
  status.protocolVersion = 1;
  status.role = "guest";
  expect(await run(pair(port))).toEqual({ ok: false, reason: "read_only" });
  status.role = "owner";
  status.pair = 401;
  expect(await run(pair(port))).toEqual({ ok: false, reason: "invalid_code" });
  expect(await run(lookup)).toEqual({ ok: false, reason: "revoked" });
  status.pair = 200;
  expect(await run(pair(port))).toEqual({ ok: true });
  const n = calls.length;
  writeFileSync(file, JSON.stringify({ host: "127.0.0.1", port, securityKey: wrong, token }));
  expect(await run(lookup)).toEqual({ ok: false, reason: "untrusted" });
  expect(calls).toHaveLength(n);
});
