import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { MACHINE_PROTOCOL_VERSION } from "@agenteschat/adapters";

/** What a real server process does with its sockets on SIGTERM, with and without `SHUTDOWN_HANDOVER_MS`. */

const NATIVE = join(import.meta.dir, "../src/native.ts");
let root = "";
let port = 0;
let url = "";
const children: Bun.Subprocess[] = [];
/** A model that never answers: a run in progress for as long as the stop lets it. */
let asked = 0;
let hangs = false;
const model = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 0,
  fetch: () => {
    asked++;
    return hangs ? new Promise<Response>(() => {}) : new Response("no", { status: 400 });
  },
});
beforeAll(() => {
  root = mkdtempSync(join(os.tmpdir(), "agentes-handover-"));
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  port = probe.port ?? 0;
  void probe.stop(true);
  url = `http://127.0.0.1:${port}`;
});
afterAll(async () => {
  for (const child of children) child.kill("SIGKILL");
  await Promise.all(children.map((child) => child.exited));
  await model.stop(true);
  rmSync(root, { recursive: true, force: true });
});

const status = () =>
  fetch(`${url}/api/health`).then(
    (res) => res.status,
    () => 0,
  );

async function start(env: Record<string, string> = {}) {
  const child = Bun.spawn([process.execPath, NATIVE, "--data", join(root, "data")], {
    env: { ...process.env, PORT: String(port), WEB_DIR: join(root, "no-web"), TELEMETRY: "off", ...env },
    stdout: "ignore",
    stderr: "ignore",
  });
  children.push(child);
  for (const until = Date.now() + 60_000; (await status()) !== 200; await Bun.sleep(100))
    if (Date.now() > until) throw new Error("the server didn't start");
  return child;
}

let cookie = "";
async function post<T>(path: string, json: unknown) {
  const res = await fetch(`${url}${path}`, {
    method: "POST",
    headers: { origin: url, "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(json),
  });
  const set = res.headers.getSetCookie().map((c) => c.split(";")[0]);
  if (set.length > 0) cookie = set.join("; ");
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

/** A socket and how it closed, once it did. */
async function dial(path: string, headers: Record<string, string>, first?: unknown) {
  const ws = new WebSocket(`${url.replace("http", "ws")}${path}`, { headers } as unknown as string[]);
  const closed = new Promise<{ code: number; at: number }>((resolve) =>
    ws.addEventListener("close", (e) => resolve({ code: e.code, at: Date.now() })),
  );
  const heard = new Promise<void>((resolve) => ws.addEventListener("message", () => resolve(), { once: true }));
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve);
    ws.addEventListener("error", reject);
  });
  if (first) {
    ws.send(JSON.stringify(first));
    await heard;
  }
  // Not the promise itself: awaiting this would wait for the close.
  return { closed };
}

const box = { hostname: "box", os: "linux", arch: "x64", version: "0.1.0", protocol: MACHINE_PROTOCOL_VERSION };
const tokens: string[] = [];
let orgId = "";

/** Every computer and one person connected, then SIGTERM. `amid`: what is in progress then. */
async function stopped(child: Bun.Subprocess, amid?: () => Promise<void>) {
  const links = await Promise.all(
    tokens.map((token) =>
      dial("/api/machines/connect", {}, { type: "hello", token, ...box, workspace: "/home/u", exec: true }),
    ),
  );
  const person = await dial(`/api/ws?orgId=${orgId}`, { origin: url, cookie });
  await amid?.();
  const from = Date.now();
  child.kill("SIGTERM");
  await Bun.sleep(300);
  const health = await status();
  const computers = (await Promise.all(links.map((l) => l.closed))).sort((a, b) => a.at - b.at);
  const app = await person.closed;
  expect(await child.exited).toBe(0);
  const exited = Date.now() - from;
  return {
    computers: computers.map((c) => ({ ...c, at: c.at - from })),
    app: { ...app, at: app.at - from },
    health,
    exited,
  };
}

test("on SIGTERM: off, every link closes at once with 1001; on, health says 503 first, then each goes with 1012 and the apps one by one, before the runs end", async () => {
  const alone = await start();
  await post("/api/auth/sign-up/email", { name: "Ana", email: "ana@example.com", password: "correct horse battery" });
  orgId = (await post<{ organization: { id: string } }>("/api/app/organizations", { name: "Acme" })).organization.id;
  for (const name of ["One", "Two"]) {
    const code = await post<{ deviceCode: string; userCode: string }>("/api/machines/device", { name, ...box });
    await post(`/api/app/organizations/${orgId}/machines/device/${code.userCode}/confirm`, { name });
    tokens.push((await post<{ token: string }>("/api/machines/device/token", { deviceCode: code.deviceCode })).token);
  }
  const api = `/api/app/organizations/${orgId}`;
  const endpoint = { style: "openai", baseURL: `http://127.0.0.1:${model.port}/v1`, models: [{ id: "slow" }] };
  const key = { provider: "custom", label: "Slow", apiKey: "not-a-real-key", endpoint, makeDefault: true };
  const { id: credentialId } = await post<{ id: string }>(`${api}/credentials`, key);
  const ada = { name: "Ada", handle: "ada", credentialId, model: `custom:${credentialId}:slow` };
  const { id: agentId } = await post<{ id: string }>(`${api}/agents`, ada);
  const { channelId } = await post<{ channelId: string }>(`${api}/dms`, { agentId });
  const off = await stopped(alone);
  expect(off.computers.map((c) => c.code)).toEqual([1001, 1001]);
  expect(off.app.code).toBe(1001);

  const again = await start({ SHUTDOWN_HANDOVER_MS: "1000", SHUTDOWN_RUN_DRAIN_MS: "5000" });
  const on = await stopped(again, async () => {
    hangs = true;
    const before = asked;
    await post(`${api}/channels/${channelId}/messages`, { body: "hello" });
    for (const until = Date.now() + 20_000; asked === before; await Bun.sleep(50))
      if (Date.now() > until) throw new Error("the run didn't start");
  });
  expect(on.health).toBe(503);
  expect(on.computers.map((c) => c.code)).toEqual([1012, 1012]);
  const [first, second] = on.computers.map((c) => c.at) as [number, number];
  expect(first).toBeGreaterThanOrEqual(1_950);
  expect(second - first).toBeGreaterThan(300);
  expect(on.app.code).toBe(1001);
  expect(on.app.at).toBeGreaterThanOrEqual(1_950);
  expect(on.exited - on.app.at).toBeGreaterThan(2_000);
}, 90_000);
