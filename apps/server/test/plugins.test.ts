import { afterEach, expect, test } from "bun:test";
import {
  type ExecVault,
  generateSecretKeyPair,
  MACHINE_PROTOCOL_VERSION,
  openSecret,
  vaultAad,
} from "@agenteschat/adapters";
import { eq, inArray, schema } from "@agenteschat/db";
import { openPersonAgentDm, PLUGIN_RECIPES, rightHandId, setAgentHold, setOrgStanding, zip } from "@agenteschat/engine";
import type { PackageCard } from "@agenteschat/tokens/agent-package";
import {
  type Browser,
  browser,
  createTestServer,
  joinByInvitation,
  ORIGIN,
  pairComputer,
  seedOrg,
  signUp,
  type TestServer,
} from "./harness";

/** A PEM block's label, joined at run time: two blocks in one file read as one key to the secret scan. */
const KEY_LABEL = ["PRIVATE", "KEY"].join(" ");

/*
 * Plugins' routes (ADR 0280): the store's catalog, installing on one agent (who manages it and "Connect apps"), what
 * the workspace's list shows of an install, removing, X's sign-in coming back, and the short-lived tokens App Store
 * Connect's program asks for with its install's own credential. The agent's computer is a fake runner whose scripts
 * all work: each prints the `AGENTES_PLUGIN <word>` line the server reads (§5).
 */

let t: TestServer;
afterEach(() => t.close());

const RUNNER = {
  hostname: "mac",
  os: "darwin",
  arch: "arm64",
  version: "0.9.0",
  protocol: MACHINE_PROTOCOL_VERSION,
  workspace: "/Users/nico/agentes",
};

const CALLBACK = `${ORIGIN}/api/app/plugins/x-api/callback`;
const X_KEYS = { clientId: "acme-client-0001", clientSecret: "acme-secret-0123456789abcdef" };
const X_STATE = "st-acme-0001";
const X_PAGE = `https://x.com/i/oauth2/authorize?response_type=code&client_id=${X_KEYS.clientId}&redirect_uri=${encodeURIComponent(CALLBACK)}&state=${X_STATE}&code_challenge=c0de&code_challenge_method=S256`;
const QR = JSON.stringify({ event: "qr_code", data: { code: "2@AcmeQrCode" } });
const LINKED = JSON.stringify({ event: "connected", data: {} });
const ISSUER = "6f1c2a9e-0000-4000-8000-00000000acde";
const KEY_ID = "ACME123456";

/** What each step's script prints when it works, by the label's last word (`Plugin <program>: <step>`). */
const DONE: Record<string, string> = {
  install: "installed",
  configure: "configured",
  remove: "removed",
  keep: "kept",
};
/** What each program says of its account at `check`. */
const ACCOUNT: Record<string, string> = {
  wacli: JSON.stringify({ authenticated: true, phone: "15550001234" }),
  xurl: JSON.stringify({ data: { id: "1", username: "acme" } }),
  asc: JSON.stringify({ data: [{ attributes: { name: "Acme Rockets" } }, { attributes: { name: "Acme Lite" } }] }),
};

/** A look at the sign-in in the background (`loginStatusScript`): its output so far, and its exit once it ended. */
const look = (out: string, exit: number | null = null) =>
  `SIZE ${out.length}\nEXIT${exit === null ? "" : ` ${exit}`}\n---\n${out}\nAGENTES_PLUGIN status\n`;

/** A request the server sent the runner, as far as these tests read it. */
interface Frame {
  type: string;
  id: string;
  op: string;
  command?: string;
  label?: string;
  approved?: boolean;
  agent?: { id: string; handle: string };
  vault?: ExecVault;
}

/** One script the server ran on the computer. */
interface Ran {
  command: string;
  label: string;
  approved: boolean;
  agent: { id: string; handle: string } | null;
}

/**
 * The agent's computer. It opens what comes sealed to it as a runner does (ADR 0144), and the sign-in it runs in the
 * background answers each look with the next output `say` gave it; a look with none waiting holds, as the real one
 * waits on the computer for a change.
 */
function fakeComputer() {
  const hub = t.engine.machineHub;
  const ran: Ran[] = [];
  const opened = new Map<string, string>();
  const said: string[] = [];
  const lookers: ((stdout: string) => void)[] = [];
  let looks = 0;
  let pair: { publicKey: string; privateKey: string } | null = null;
  const reply = (frame: unknown) => hub.message(conn, JSON.stringify(frame));
  const nextLook = () =>
    new Promise<string>((resolve) => {
      looks++;
      const ready = said.shift();
      if (ready === undefined) lookers.push(resolve);
      else resolve(ready);
    });
  async function answer(frame: Frame) {
    const ok = (data: unknown) => reply({ type: "result", id: frame.id, ok: true, data });
    if (frame.op === "vault.key") {
      pair ??= await generateSecretKeyPair();
      const expiresAt = new Date(Date.now() + 60_000).toISOString();
      return ok({ vaultKey: { keyId: "computer-key-1", publicKey: pair.publicKey, expiresAt } });
    }
    if (frame.op !== "exec") return ok({});
    const command = frame.command ?? "";
    ran.push({ command, label: frame.label ?? "", approved: frame.approved === true, agent: frame.agent ?? null });
    const vault = frame.vault;
    for (const key of vault?.keys ?? []) {
      const aad = vaultAad({
        keyId: vault?.keyId ?? "",
        agentId: frame.agent?.id ?? "",
        use: { kind: "env", name: key.name },
      });
      opened.set(key.name, await openSecret(pair?.privateKey ?? "", key.box, aad));
    }
    const printed = (stdout: string) => ok({ exitCode: 0, stdout, stderr: "", timedOut: false });
    const [program = "", step = ""] = (frame.label ?? "").replace(/^Plugin /, "").split(": ");
    if (step === "sign in") {
      if (command.includes("AGENTES_PLUGIN status")) return printed(await nextLook());
      if (command.includes("code.tmp")) return printed("AGENTES_PLUGIN sent\n");
      if (command.includes("AGENTES_PLUGIN stopped")) return printed("AGENTES_PLUGIN stopped\n");
      return printed("AGENTES_PLUGIN started\n");
    }
    if (step === "check") return printed(`${ACCOUNT[program] ?? ""}\nAGENTES_PLUGIN checked\n`);
    return printed(`AGENTES_PLUGIN ${DONE[step] ?? step}\n`);
  }
  const conn = hub.open({
    send(text: string) {
      const frame = JSON.parse(text) as Frame;
      if (frame.type === "request") setTimeout(() => void answer(frame), 1);
    },
    close() {},
  });
  return {
    ran,
    opened,
    /** How many looks at the sign-in the server asked for. */
    looks: () => looks,
    /** The scripts run for a step: `install`, `configure`, `sign in`, `check`, `remove`. */
    step: (step: string) => ran.filter((r) => r.label.endsWith(`: ${step}`)),
    /** What the sign-in in the background prints next. */
    say(stdout: string) {
      const waiting = lookers.shift();
      if (waiting) waiting(stdout);
      else said.push(stdout);
    },
    hello: (token: string) =>
      hub.message(conn, JSON.stringify({ type: "hello", token, ...RUNNER, exec: true, accounts: [] })),
  };
}

type Api = (path: string, init?: Parameters<Browser>[1]) => Promise<Response>;

async function workspace() {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const seeded = await seedOrg(owner);
  const api: Api = (path, init) => owner(`/api/app/organizations/${seeded.orgId}${path}`, init);
  const ana = await joinByInvitation(t, owner, seeded.orgId, "ana@example.com");
  const asAna: Api = (path, init) => ana(`/api/app/organizations/${seeded.orgId}${path}`, init);
  return { ...seeded, owner, api, ana, asAna };
}

type Workspace = Awaited<ReturnType<typeof workspace>>;

/** A computer paired as "mac", answering, and picked as the agent's. */
async function computerFor(w: Workspace, agentId = w.agentId) {
  const mac = await pairComputer(t, w.api, { ...RUNNER, exec: true }, { name: "mac" });
  const computer = fakeComputer();
  await computer.hello(mac.token);
  await useComputer(w, agentId, mac.machineId);
  return { ...computer, machineId: mac.machineId };
}

async function useComputer(w: Workspace, agentId: string, machineId: string) {
  const res = await w.api(`/agents/${agentId}/computer/target`, { method: "PUT", json: { machineId } });
  expect(res.status).toBe(200);
}

async function secondAgent(w: Workspace) {
  const res = await w.api("/agents", {
    json: {
      name: "Ops",
      handle: "ops",
      model: "claude-sonnet-5-5",
      credentialId: w.credentialId,
      monthlyBudgetUsd: 10,
    },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

const meId = async (b: Browser) => ((await (await b("/api/app/me")).json()) as { user: { id: string } }).user.id;

const errorOf = async (r: Response) =>
  ((await r.json()) as { error: { code: string; params?: Record<string, unknown> } }).error;

/** The install as the database keeps it (more than any app is shown). */
const installRow = async (id: string) =>
  (await t.db.select().from(schema.agentPlugins).where(eq(schema.agentPlugins.id, id)))[0] ?? null;

/** Waits for what the server does on its own (it drives an install after answering). */
async function until<T>(what: string, read: () => Promise<T>, done: (value: T) => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > end) throw new Error(`no ${what}: ${JSON.stringify(value)}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Lets what the server does after a reply (its next save, its next look) land. */
const settle = async () => {
  for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 5));
};

interface Install {
  id: string;
  plugin: string;
  agentId: string;
  status: string;
  step: string | null;
  account: string | null;
  error: string | null;
  version: string | null;
  machine: { id: string; name: string } | null;
  detail: Record<string, unknown>;
}

/** Every field an install is sent with: never its keys' Vault names, its lease, its credential's hash. */
const INSTALL_FIELDS = [
  "account",
  "agentId",
  "checkedAt",
  "createdAt",
  "detail",
  "error",
  "id",
  "installedByUserId",
  "machine",
  "plugin",
  "readyAt",
  "status",
  "step",
  "updatedAt",
  "version",
];

const listOf = async (api: Api, agentId?: string) => {
  const res = await api(`/plugins${agentId ? `?agentId=${agentId}` : ""}`);
  expect(res.status).toBe(200);
  return ((await res.json()) as { plugins: Install[] }).plugins;
};

/** An App Store Connect API key as Apple hands it out: a P-256 key in a PKCS #8 PEM (`.p8`). */
async function appleKey() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const der = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
  const pem = `-----BEGIN ${KEY_LABEL}-----\n${der.match(/.{1,64}/g)?.join("\n")}\n-----END ${KEY_LABEL}-----\n`;
  return { pem, publicKey: pair.publicKey };
}

test("the catalog: each plugin as the store draws it, never a field's Vault name or shape, nor a program's builds", async () => {
  const w = await workspace();
  // Any member reads it: the store shows every plugin, whoever installs them.
  const res = await w.asAna("/plugins/catalog");
  expect(res.status).toBe(200);
  const catalog = (await res.json()) as {
    plugins: (Record<string, unknown> & { id: keyof typeof PLUGIN_RECIPES; fields: Record<string, unknown>[] })[];
    xCallbackUrl: string;
  };
  expect(catalog.xCallbackUrl).toBe(CALLBACK);
  expect(catalog.plugins.map((p) => p.id)).toEqual([
    "whatsapp",
    "x-api",
    "telegram",
    "app-store-connect",
    "google-play",
    "heygen",
  ]);
  for (const p of catalog.plugins) {
    const recipe = PLUGIN_RECIPES[p.id];
    expect(Object.keys(p).sort()).toEqual([
      "brand",
      "brandColor",
      "category",
      "fields",
      "id",
      "keyOnServer",
      "notice",
      "program",
      "steps",
    ]);
    expect(p).toMatchObject({
      category: recipe.category,
      brand: recipe.brand,
      steps: recipe.steps,
      notice: recipe.notice,
    });
    // The program as people read it: name, version, where it comes from, its license; never its builds.
    expect(p.program).toEqual(
      recipe.program
        ? {
            name: recipe.program.name,
            version: recipe.program.version,
            source: recipe.program.source,
            license: recipe.program.license,
          }
        : null,
    );
    // A field: what the form draws, never the Vault variable it goes to nor the shape the server checks.
    for (const field of p.fields)
      expect(Object.keys(field).every((k) => ["id", "kind", "accept", "maxBytes"].includes(k))).toBe(true);
  }
  const byId = Object.fromEntries(catalog.plugins.map((p) => [p.id, p]));
  expect(byId.whatsapp).toMatchObject({ notice: "unofficial", fields: [], keyOnServer: false });
  expect(byId["x-api"]).toMatchObject({
    notice: "paid",
    fields: [
      { id: "clientId", kind: "text" },
      { id: "clientSecret", kind: "secret" },
    ],
  });
  expect(byId.telegram).toMatchObject({ program: null, fields: [{ id: "token", kind: "secret" }] });
  // App Store Connect's key stays on the server.
  expect(byId["app-store-connect"]).toMatchObject({
    keyOnServer: true,
    fields: [
      { id: "issuerId", kind: "text" },
      { id: "keyId", kind: "text" },
      { id: "privateKey", kind: "file", accept: ".p8", maxBytes: 4096 },
    ],
  });
  expect(byId["google-play"]).toMatchObject({
    fields: [{ id: "serviceAccount", kind: "file", accept: ".json", maxBytes: 8192 }],
  });
  // HeyGen asks for nothing first: the person types the code its program asks for on HeyGen's page.
  expect(byId.heygen).toMatchObject({
    category: "marketing",
    notice: null,
    fields: [],
    keyOnServer: false,
    steps: ["program", "device", "check"],
  });
});

test("installing takes managing the agent and Connect apps: a member is refused, and so is a role with only one of them", async () => {
  const w = await workspace();
  const whatsapp = { plugin: "whatsapp", agentId: w.agentId };
  expect((await w.asAna("/plugins", { json: whatsapp })).status).toBe(403);

  const anaId = await meId(w.ana);
  const role = async (name: string, permissions: string[]) => {
    const res = await w.api("/roles", { json: { name, permissions } });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };
  const give = async (roleId: string) => {
    const res = await w.api(`/members/${anaId}/roles`, {
      method: "PUT",
      json: { roleIds: [roleId], mailLossSeen: [] },
    });
    expect(res.status).toBe(200);
  };
  // "Edit agents" alone, then "Connect apps" alone: still refused.
  for (const [name, permission] of [
    ["Agents", "manage_agents"],
    ["Apps", "manage_connectors"],
  ] as const) {
    await give(await role(name, [permission]));
    const refused = await w.asAna("/plugins", { json: whatsapp });
    expect([refused.status, (await errorOf(refused)).code]).toEqual([403, "forbidden"]);
  }
  // Both: on to the agent's computer, which it doesn't have yet.
  await give(await role("Both", ["manage_agents", "manage_connectors"]));
  const noComputer = await w.asAna("/plugins", { json: whatsapp });
  expect([noComputer.status, (await errorOf(noComputer)).code]).toEqual([409, "plugin.no_computer"]);
  // One picked that isn't answering: offline, by its name.
  const mac = await pairComputer(t, w.api, { ...RUNNER, exec: true }, { name: "mac" });
  await useComputer(w, w.agentId, mac.machineId);
  const offline = await w.asAna("/plugins", { json: whatsapp });
  expect(offline.status).toBe(409);
  expect(await errorOf(offline)).toMatchObject({ code: "plugin.computer_offline", params: { computer: "mac" } });
  // It answers: installed, by Ana.
  const computer = fakeComputer();
  await computer.hello(mac.token);
  const installed = await w.asAna("/plugins", { json: whatsapp });
  expect(installed.status).toBe(201);
  const { plugin } = (await installed.json()) as { plugin: Install & { installedByUserId: string } };
  expect(plugin.installedByUserId).toBe(anaId);
  expect((await t.db.select().from(schema.agentPlugins)).map((r) => r.id)).toEqual([plugin.id]);
});

test("values that don't fit are refused with the code the app says, naming the field; nothing is kept", async () => {
  const w = await workspace();
  const items = async () => (await t.db.select({ id: schema.vaultItems.id }).from(schema.vaultItems)).length;
  const before = await items();
  const refusal = async (body: Record<string, unknown>) => {
    const res = await w.api("/plugins", { json: { agentId: w.agentId, ...body } });
    return { status: res.status, ...(await errorOf(res)) };
  };
  expect(await refusal({ plugin: "x-api", values: { clientId: X_KEYS.clientId } })).toMatchObject({
    status: 400,
    code: "plugin.field_missing",
    params: { field: "clientSecret" },
  });
  expect(await refusal({ plugin: "x-api", values: { ...X_KEYS, clientId: "not an id!" } })).toMatchObject({
    status: 400,
    code: "plugin.field_wrong",
    params: { field: "clientId" },
  });
  expect(await refusal({ plugin: "telegram", values: { token: "12345" } })).toMatchObject({
    status: 400,
    code: "plugin.field_wrong",
    params: { field: "token" },
  });
  expect(
    await refusal({
      plugin: "app-store-connect",
      values: { issuerId: ISSUER, keyId: KEY_ID, privateKey: "not a key" },
    }),
  ).toMatchObject({ status: 400, code: "plugin.file_wrong", params: { field: "privateKey" } });
  expect(
    await refusal({
      plugin: "app-store-connect",
      values: { issuerId: ISSUER, keyId: KEY_ID, privateKey: `-----BEGIN ${KEY_LABEL}-----\n${"A".repeat(5000)}\n` },
    }),
  ).toMatchObject({ status: 400, code: "plugin.file_too_large", params: { field: "privateKey" } });
  expect(
    await refusal({
      plugin: "google-play",
      values: { serviceAccount: JSON.stringify({ type: "authorized_user", client_id: "acme" }) },
    }),
  ).toMatchObject({ status: 400, code: "plugin.file_wrong", params: { field: "serviceAccount" } });
  expect(await refusal({ plugin: "whatsapp", phone: "12" })).toMatchObject({ status: 400, code: "plugin.phone_wrong" });
  expect(await refusal({ plugin: "fax" })).toMatchObject({ status: 400, code: "invalid_request" });
  // A body far past any key file is refused before it is read whole.
  expect(await refusal({ plugin: "google-play", values: { serviceAccount: "x".repeat(70_000) } })).toMatchObject({
    status: 413,
    code: "plugin.file_too_large",
  });
  expect(await t.db.select().from(schema.agentPlugins)).toEqual([]);
  expect(await items()).toBe(before);
});

test("WhatsApp on Dev's computer: the program, a code to scan, linked, ready; one per agent and one per shared computer", async () => {
  const w = await workspace();
  const computer = await computerFor(w);
  computer.say(look(QR));
  const res = await w.api("/plugins", { json: { plugin: "whatsapp", agentId: w.agentId } });
  expect(res.status).toBe(201);
  const { plugin } = (await res.json()) as { plugin: Install };
  expect(plugin).toMatchObject({
    plugin: "whatsapp",
    agentId: w.agentId,
    status: "installing",
    step: "program",
    account: null,
    machine: { id: computer.machineId, name: "mac" },
    detail: {},
  });

  // The server drives the rest on the computer: each script approved by the click, run as the agent.
  const waiting = await until(
    "code to scan",
    () => installRow(plugin.id),
    (r) => r?.detail.qr !== undefined,
  );
  // It looks again at once, and that look waits for the phone.
  await until(
    "the next look",
    async () => computer.looks(),
    (n) => n === 2,
  );
  expect(computer.ran.map((r) => r.label)).toEqual([
    "Plugin wacli: install",
    "Plugin wacli: sign in",
    "Plugin wacli: sign in",
    "Plugin wacli: sign in",
  ]);
  expect(computer.ran.every((r) => r.approved && r.agent?.id === w.agentId && r.agent.handle === "dev")).toBe(true);
  expect(waiting).toMatchObject({ status: "waiting", step: "scan" });
  // The row keeps what the server reads the sign-in with; the list sends only what the screen shows.
  expect(Object.keys(waiting?.detail ?? {})).toEqual(expect.arrayContaining(["loginStartedAt", "seen", "qr"]));
  const [shown, ...others] = await listOf(w.api);
  expect(others).toEqual([]);
  expect(Object.keys(shown ?? {}).sort()).toEqual(INSTALL_FIELDS);
  expect(shown).toMatchObject({ id: plugin.id, status: "waiting", step: "scan", detail: { qr: "2@AcmeQrCode" } });
  expect(Object.keys(shown?.detail ?? {})).toEqual(["qr"]);
  // Anyone in the workspace reads the list, every agent's or one agent's.
  expect((await listOf(w.asAna)).map((p) => p.id)).toEqual([plugin.id]);
  expect((await listOf(w.api, w.agentId)).map((p) => p.id)).toEqual([plugin.id]);

  // While it waits for the phone, the same agent can't have it twice.
  const again = await w.api("/plugins", { json: { plugin: "whatsapp", agentId: w.agentId } });
  expect([again.status, (await errorOf(again)).code]).toEqual([409, "plugin.installed"]);
  // Nor another agent on the same computer, where agents share one user and so the program's sign-in.
  const ops = await secondAgent(w);
  await useComputer(w, ops, computer.machineId);
  const taken = await w.api("/plugins", { json: { plugin: "whatsapp", agentId: ops } });
  expect(taken.status).toBe(409);
  expect(await errorOf(taken)).toMatchObject({
    code: "plugin.computer_taken",
    params: { agent: "Dev", computer: "mac" },
  });
  expect(await listOf(w.api, ops)).toEqual([]);

  // The phone links it: the account is checked and the plugin is ready, as its number.
  computer.say(look(`${QR}\n${LINKED}`, 0));
  await until(
    "ready",
    () => installRow(plugin.id),
    (r) => r?.status === "ready",
  );
  const one = await w.api(`/plugins/${plugin.id}`);
  expect(one.status).toBe(200);
  expect(((await one.json()) as { plugin: Install }).plugin).toMatchObject({
    status: "ready",
    step: null,
    account: "+15550001234",
    version: PLUGIN_RECIPES.whatsapp.program?.version,
    error: null,
    detail: {},
  });
  expect(computer.step("check")).toHaveLength(1);
  const unknown = await w.api(`/plugins/${crypto.randomUUID()}`);
  expect([unknown.status, (await errorOf(unknown)).code]).toEqual([404, "plugin.not_found"]);
});

/** X's plugin installed on Dev up to X's own sign-in page, which the computer's sign-in printed. */
/** The phone app's requests: our cookie, no Origin, the app's header (ADR 0035). */
const PHONE = { origin: null, headers: { "x-agentes-client": "mobile" } };

async function xUpToSignIn(w: Workspace, { app = false }: { app?: boolean } = {}) {
  const computer = await computerFor(w);
  computer.say(look(`Open this page to sign in:\n${X_PAGE}\n`));
  const res = await w.api("/plugins", {
    json: { plugin: "x-api", agentId: w.agentId, values: X_KEYS },
    ...(app ? PHONE : {}),
  });
  expect(res.status).toBe(201);
  const text = await res.text();
  const { plugin } = JSON.parse(text) as { plugin: Install };
  await until(
    "X's sign-in page",
    () => installRow(plugin.id),
    (r) => typeof r?.detail.url === "string",
  );
  // The server looks again, and that look waits for what the person does on X's page.
  await until(
    "the next look",
    async () => computer.looks(),
    (n) => n === 2,
  );
  return { computer, plugin, text };
}

test("X API: its keys go to the Vault for that agent alone and reach the computer sealed; X's page comes back for who started it", async () => {
  const w = await workspace();
  const { computer, plugin, text } = await xUpToSignIn(w);
  expect(text).not.toContain(X_KEYS.clientSecret);

  // The keys: in the Vault, the team's (the owner manages credentials), shared with Dev alone, named for it.
  const row = await installRow(plugin.id);
  const items = await t.db
    .select()
    .from(schema.vaultItems)
    .where(inArray(schema.vaultItems.id, row?.vaultItemIds ?? []));
  expect(
    items
      .map((i) => ({
        name: i.keyName,
        owner: i.ownerUserId,
        agents: i.agentIds,
        all: i.allAgents,
        everyone: i.audienceEveryone,
      }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name))),
  ).toEqual([
    { name: "XURL_CLIENT_ID_DEV", owner: null, agents: [w.agentId], all: false, everyone: false },
    { name: "XURL_CLIENT_SECRET_DEV", owner: null, agents: [w.agentId], all: false, everyone: false },
  ]);
  // On the computer they come sealed with its configure step, under the program's own names, never in a command.
  expect(computer.step("configure")).toHaveLength(1);
  expect(Object.fromEntries(computer.opened)).toEqual({
    XURL_CLIENT_ID: X_KEYS.clientId,
    XURL_CLIENT_SECRET: X_KEYS.clientSecret,
  });
  expect(computer.ran.some((r) => r.command.includes(X_KEYS.clientSecret))).toBe(false);

  // Its screen: X's page to open and the address the person's X app allows; not the Vault's names, not the state.
  const one = await w.api(`/plugins/${plugin.id}`);
  const shown = ((await one.json()) as { plugin: Install }).plugin;
  expect(shown).toMatchObject({ status: "waiting", step: "signIn" });
  expect(shown.detail).toEqual({ url: X_PAGE, callbackUrl: CALLBACK });
  const listed = await (await w.api("/plugins")).text();
  for (const hidden of [X_KEYS.clientSecret, "XURL_CLIENT", "loginStartedAt", "tokenHash", "vaultItemIds"])
    expect(listed).not.toContain(hidden);

  // X sends the browser back: a navigation, so a sign-in page first when it has no session.
  const back = `/api/app/plugins/x-api/callback?state=${X_STATE}&code=c0de-acme`;
  const anonymous = await t.app.request(back);
  expect(anonymous.status).toBe(302);
  expect(anonymous.headers.get("location")).toBe(`/login?redirect=${encodeURIComponent(back)}`);
  // Only for who started it: someone else with the same link goes home, and the computer hears nothing.
  const other = await w.ana(back, { origin: null });
  expect([other.status, other.headers.get("location")]).toEqual([302, `${ORIGIN}/`]);
  // A state nobody waits for (an old tab): home too.
  const stale = await w.owner(`/api/app/plugins/x-api/callback?state=st-old&code=c0de-acme`, { origin: null });
  expect([stale.status, stale.headers.get("location")]).toEqual([302, `${ORIGIN}/`]);
  expect(computer.ran.filter((r) => r.command.includes("code.tmp"))).toEqual([]);
  expect((await installRow(plugin.id))?.status).toBe("waiting");

  // Who started it: the address X sent goes to the computer's sign-in, and the browser goes back to the store.
  const mine = await w.owner(back, { origin: null });
  expect(mine.status).toBe(302);
  expect(mine.headers.get("location")).toBe(
    `${ORIGIN}/org/${w.orgId}/connectors?service=${encodeURIComponent("plugin:x-api")}`,
  );
  const handed = computer.ran.filter((r) => r.command.includes("code.tmp"));
  expect(handed).toHaveLength(1);
  expect(handed[0]?.command).toContain(`${CALLBACK}?state=${X_STATE}&code=c0de-acme`);
  expect(await installRow(plugin.id)).toMatchObject({
    status: "installing",
    detail: expect.objectContaining({ linked: true }),
  });

  // xurl finishes the sign-in: the account is checked, the plugin ready as the X account.
  computer.say(look(`Open this page to sign in:\n${X_PAGE}\nSigned in.\n`, 0));
  const ready = await until(
    "ready",
    () => installRow(plugin.id),
    (r) => r?.status === "ready",
  );
  expect(ready).toMatchObject({ account: "@acme", error: null });
});

test("X's sign-in opened by the phone app: X's return goes on to the app, whose own session finishes it", async () => {
  const w = await workspace();
  const { computer, plugin } = await xUpToSignIn(w, { app: true });
  // What the app shows is what the web shows: that the app opened it is the server's alone.
  const shown = ((await (await w.api(`/plugins/${plugin.id}`, PHONE)).json()) as { plugin: Install }).plugin;
  expect(shown.detail).toEqual({ url: X_PAGE, callbackUrl: CALLBACK });

  // The system's sign-in browser has no session of ours: no sign-in page, the query goes on to the app's link.
  const back = await browser(t)(`/api/app/plugins/x-api/callback?state=${X_STATE}&code=c0de-acme`, { origin: null });
  expect(back.status).toBe(302);
  expect(back.headers.get("location")).toBe(`agenteschat://connectors/plugin-return?state=${X_STATE}&code=c0de-acme`);
  expect(computer.ran.filter((r) => r.command.includes("code.tmp"))).toEqual([]);

  // Someone else with the same query: nothing waits on it for them, and the computer hears nothing.
  const search = `?state=${X_STATE}&code=c0de-acme`;
  const theirs = await w.asAna("/plugins/x-api/return", { ...PHONE, json: { search } });
  expect(theirs.status).toBe(409);
  expect(await errorOf(theirs)).toMatchObject({ code: "plugin.not_waiting" });
  expect(computer.ran.filter((r) => r.command.includes("code.tmp"))).toEqual([]);

  // The app sends it with its own session: the address X sent reaches the computer's sign-in.
  const mine = await w.api("/plugins/x-api/return", { ...PHONE, json: { search } });
  expect(mine.status).toBe(200);
  expect(((await mine.json()) as { plugin: Install }).plugin).toMatchObject({ id: plugin.id, status: "installing" });
  const handed = computer.ran.filter((r) => r.command.includes("code.tmp"));
  expect(handed).toHaveLength(1);
  expect(handed[0]?.command).toContain(`${CALLBACK}?state=${X_STATE}&code=c0de-acme`);
  // Done once: the same query again finds nothing waiting.
  const again = await w.api("/plugins/x-api/return", { ...PHONE, json: { search } });
  expect(again.status).toBe(409);
});

test("X's page refused on the phone: the app's link says so, and the install stops", async () => {
  const w = await workspace();
  const { plugin } = await xUpToSignIn(w, { app: true });
  const back = await browser(t)(`/api/app/plugins/x-api/callback?state=${X_STATE}&error=access_denied`, {
    origin: null,
  });
  expect(back.headers.get("location")).toBe(
    `agenteschat://connectors/plugin-return?state=${X_STATE}&error=access_denied`,
  );
  const res = await w.api("/plugins/x-api/return", {
    ...PHONE,
    json: { search: `?state=${X_STATE}&error=access_denied` },
  });
  expect(res.status).toBe(200);
  expect(((await res.json()) as { plugin: Install }).plugin).toMatchObject({
    id: plugin.id,
    status: "failed",
    error: "signin_refused",
  });
});

test("X's page refused: the install stops and says so, whatever the computer's sign-in says next", async () => {
  const w = await workspace();
  const { computer, plugin } = await xUpToSignIn(w);
  const refused = await w.owner(`/api/app/plugins/x-api/callback?state=${X_STATE}&error=access_denied`, {
    origin: null,
  });
  // Back to the store, where the flow says why.
  expect(refused.headers.get("location")).toBe(
    `${ORIGIN}/org/${w.orgId}/connectors?service=${encodeURIComponent("plugin:x-api")}`,
  );
  expect(await installRow(plugin.id)).toMatchObject({ status: "failed", error: "signin_refused" });
  // The look the server was waiting on comes back with nothing new: the install stays stopped, and nobody looks again.
  computer.say(look(`Open this page to sign in:\n${X_PAGE}\n`));
  await settle();
  expect(await installRow(plugin.id)).toMatchObject({ status: "failed", error: "signin_refused" });
  expect(computer.looks()).toBe(2);
  const shown = ((await (await w.api(`/plugins/${plugin.id}`)).json()) as { plugin: Install }).plugin;
  expect(shown).toMatchObject({ status: "failed", error: "signin_refused" });
  expect(shown.detail.url).toBeUndefined();
});

test("App Store Connect: its key stays on the server; the computer's credential gets short tokens, none while held or paused, none after Remove", async () => {
  const w = await workspace();
  const computer = await computerFor(w);
  const key = await appleKey();
  const res = await w.api("/plugins", {
    json: {
      plugin: "app-store-connect",
      agentId: w.agentId,
      values: { issuerId: ISSUER, keyId: KEY_ID, privateKey: key.pem },
    },
  });
  expect(res.status).toBe(201);
  const { plugin } = (await res.json()) as { plugin: Install };
  const ready = await until(
    "ready",
    () => installRow(plugin.id),
    (r) => r?.status === "ready",
  );
  expect(ready).toMatchObject({
    account: "Acme Rockets, Acme Lite",
    version: PLUGIN_RECIPES["app-store-connect"].program?.version,
  });
  expect(computer.ran.map((r) => r.label.split(": ")[1])).toEqual(["install", "configure", "check"]);

  // The key and its ids are in the Vault shared with no agent: the computer only ever gets the install's credential.
  const items = await t.db
    .select()
    .from(schema.vaultItems)
    .where(inArray(schema.vaultItems.id, ready?.vaultItemIds ?? []));
  expect(items.map((i) => i.keyName).sort()).toEqual(["ASC_ISSUER_ID_DEV", "ASC_KEY_ID_DEV", "ASC_PRIVATE_KEY_DEV"]);
  expect(items.every((i) => i.agentIds.length === 0 && !i.allAgents)).toBe(true);
  expect([...computer.opened.keys()]).toEqual(["AGENTES_PLUGIN_CREDENTIAL"]);
  const credential = computer.opened.get("AGENTES_PLUGIN_CREDENTIAL") ?? "";
  expect(credential).toMatch(new RegExp(`^agp_${plugin.id}_[A-Za-z0-9_-]{43}$`));
  const body = key.pem.split("\n")[1] ?? "";
  expect(computer.ran.some((r) => r.command.includes(body) || r.command.includes(credential))).toBe(false);
  // Only its hash is kept.
  expect(ready?.tokenHash).toMatch(/^[0-9a-f]{64}$/);

  const token = (authorization?: string) =>
    t.app.request("/api/plugins/token", { method: "POST", headers: authorization ? { authorization } : {} });
  // No credential, one of another shape, or the right shape with the wrong secret: 401, the same words.
  const last = credential.at(-1) === "A" ? "B" : "A";
  for (const given of [undefined, "Bearer agp_nonsense", `Bearer ${credential.slice(0, -1)}${last}`, credential]) {
    const refused = await token(given);
    expect(refused.status).toBe(401);
    expect(await refused.text()).toBe("This plugin's credential isn't valid.");
  }

  // The install's credential: a token Apple takes, for 19 minutes, signed with the team's key; never cached.
  const signed = await token(`Bearer ${credential}`);
  expect(signed.status).toBe(200);
  expect(signed.headers.get("cache-control")).toBe("no-store");
  const jwt = await signed.text();
  const [header = "", payload = "", signature = ""] = jwt.split(".");
  const part = (s: string) => JSON.parse(Buffer.from(s, "base64url").toString()) as Record<string, unknown>;
  expect(part(header)).toEqual({ alg: "ES256", kid: KEY_ID, typ: "JWT" });
  const claims = part(payload) as { iss: string; aud: string; iat: number; exp: number };
  expect(claims).toMatchObject({ iss: ISSUER, aud: "appstoreconnect-v1" });
  expect(claims.exp - claims.iat).toBe(19 * 60);
  const verified = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    key.publicKey,
    Buffer.from(signature, "base64url"),
    new TextEncoder().encode(`${header}.${payload}`),
  );
  expect(verified).toBe(true);

  // A held agent gets none, nor a paused workspace; both let go, it gets one again.
  await setAgentHold(t.db, w.orgId, w.agentId, { held: true, reason: "Review" });
  expect((await token(`Bearer ${credential}`)).status).toBe(403);
  await setAgentHold(t.db, w.orgId, w.agentId, { held: false, reason: null });
  expect((await token(`Bearer ${credential}`)).status).toBe(200);
  const standing = { db: t.db, pubsub: t.adapters.pubsub };
  await setOrgStanding(standing, w.orgId, { state: "hold", reason: null, notice: "silent" });
  expect((await token(`Bearer ${credential}`)).status).toBe(403);
  await setOrgStanding(standing, w.orgId, { state: "active", reason: null, notice: "silent" });
  expect((await token(`Bearer ${credential}`)).status).toBe(200);

  // "Remove" takes who manages the agent and "Connect apps": a member can't.
  expect((await w.asAna(`/plugins/${plugin.id}`, { method: "DELETE" })).status).toBe(403);
  const removed = await w.api(`/plugins/${plugin.id}`, { method: "DELETE" });
  expect(removed.status).toBe(204);
  // The program leaves the computer, the keys the Vault, the line the list; the credential is taken back.
  expect(computer.step("remove")).toHaveLength(1);
  expect(
    await t.db
      .select()
      .from(schema.vaultItems)
      .where(inArray(schema.vaultItems.id, ready?.vaultItemIds ?? [])),
  ).toEqual([]);
  expect(await installRow(plugin.id)).toBeNull();
  expect(await listOf(w.api)).toEqual([]);
  expect((await token(`Bearer ${credential}`)).status).toBe(401);
  const gone = await w.api(`/plugins/${plugin.id}`, { method: "DELETE" });
  expect([gone.status, (await errorOf(gone)).code]).toEqual([404, "plugin.not_found"]);
});

/**
 * An .agentes package sent to Lodi in the owner's DM (ADR 0301), asking for HeyGen on Luma: Lodi's card, as the
 * owner's app reads it, and the call that installs the package from it.
 */
async function packageWithHeyGen(w: Workspace) {
  const ownerId = await meId(w.owner);
  const lodiId = await rightHandId(t.db, w.orgId);
  if (!lodiId) throw new Error("Missing Lodi");
  const dmId = (await openPersonAgentDm(t.db, w.orgId, ownerId, lodiId)).id;
  const manifest = {
    version: 1,
    name: "Studio",
    agents: [
      { name: "Luma", handle: "luma", instructions: "Write the weekly video." },
      { name: "Cadu", handle: "cadu", instructions: "Cut the clips." },
    ],
    plugins: [{ plugin: "heygen", agent: "luma", why: "Record the weekly video" }],
  };
  const form = new FormData();
  const bytes = zip([["manifest.json", JSON.stringify(manifest)]]);
  form.set("file", new File([new Uint8Array(bytes)], "studio.agentes", { type: "application/zip" }));
  form.set("channelId", dmId);
  const upload = await w.api("/artifacts/files", { method: "POST", body: form });
  expect(upload.status).toBe(201);
  const { id: fileId } = (await upload.json()) as { id: string };
  const posted = await w.api(`/channels/${dmId}/messages`, {
    json: { body: "", attachments: [fileId], clientId: crypto.randomUUID() },
  });
  expect(posted.status).toBe(201);
  const source = (await posted.json()) as { id: string };
  const listed = (await (await w.api(`/channels/${dmId}/messages`)).json()) as {
    messages: { id: string; meta: { actionCard?: PackageCard } }[];
  };
  const message = listed.messages.find((m) => m.meta?.actionCard?.sourceMessageId === source.id);
  const card = message?.meta.actionCard;
  if (!message || !card) throw new Error("No package card");
  const install = async () => {
    const res = await w.api(`/agent-packages/${message.id}`, { json: { decision: "install", digest: card.digest } });
    expect(res.status).toBe(200);
    const [luma = "", cadu = ""] = ((await res.json()) as { card: PackageCard }).card.agentIds ?? [];
    return { luma, cadu };
  };
  return { messageId: message.id, card, install, ownerId };
}

/** Whether the agent holds Run code (`sandbox:run`), as its own grant. */
const runsCode = async (agentId: string) =>
  (await t.db.select().from(schema.agentScopes).where(eq(schema.agentScopes.agentId, agentId))).some(
    (g) => g.scope === "sandbox:run" && g.connectionId === null,
  );

test("a plugin an .agentes package asked for installs from Lodi's card, by its sender alone, and turns on Run code for its agent", async () => {
  const w = await workspace();
  const pkg = await packageWithHeyGen(w);
  expect(pkg.card.plugins).toEqual([{ plugin: "heygen", agent: "luma", why: "Record the weekly video" }]);
  const fromCard = (agentId: string, plugin = "heygen", api = w.api) =>
    api("/plugins", { json: { plugin, agentId, fromPackage: pkg.messageId } });
  const refusal = async (res: Response) => [res.status, (await errorOf(res)).code];

  // Before the package is installed, its card installs nothing.
  expect(await refusal(await fromCard(w.agentId))).toEqual([409, "agent_package.not_installed"]);
  const { luma, cadu } = await pkg.install();
  // The package's agents start without Run code (ADR 0301).
  expect(await runsCode(luma)).toBe(false);

  // Only what the card asked for: HeyGen on Luma. Not on Cadu, not another plugin, not someone else's card.
  expect(await refusal(await fromCard(cadu))).toEqual([404, "agent_package.plugin"]);
  expect(await refusal(await fromCard(luma, "whatsapp"))).toEqual([404, "agent_package.plugin"]);
  expect(await refusal(await fromCard(luma, "heygen", w.asAna))).toEqual([404, "not_found"]);

  // The plugin's own checks come next, and a refusal gives nothing: Luma's computer doesn't answer yet.
  const mac = await pairComputer(t, w.api, { ...RUNNER, exec: true }, { name: "mac" });
  await useComputer(w, luma, mac.machineId);
  expect(await refusal(await fromCard(luma))).toEqual([409, "plugin.computer_offline"]);
  expect(await runsCode(luma)).toBe(false);

  const computer = fakeComputer();
  await computer.hello(mac.token);
  const res = await fromCard(luma);
  expect(res.status).toBe(201);
  const { plugin } = (await res.json()) as { plugin: Install & { installedByUserId: string } };
  expect(plugin).toMatchObject({
    plugin: "heygen",
    agentId: luma,
    status: "installing",
    installedByUserId: pkg.ownerId,
  });
  // HeyGen's program runs on Luma's computer: Run code is on, given by the owner, once, in the audit.
  expect(await runsCode(luma)).toBe(true);
  expect(await runsCode(cadu)).toBe(false);
  const [grant] = await t.db
    .select()
    .from(schema.agentScopes)
    .where(eq(schema.agentScopes.agentId, luma))
    .then((rows) => rows.filter((g) => g.scope === "sandbox:run"));
  expect(grant?.grantedByUserId).toBe(pkg.ownerId);
  const audits = await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.targetId, luma));
  expect(audits.filter((a) => a.action === "agent.access_changed").map((a) => a.details)).toEqual([
    { scopes: ["sandbox:run"], plugin: "heygen" },
  ]);
  await until(
    "the program",
    async () => computer.step("install").length,
    (n) => n === 1,
  );
  // Installed and under way: the card's call is the ordinary install's from here.
  expect(await refusal(await fromCard(luma))).toEqual([409, "plugin.installed"]);
});
