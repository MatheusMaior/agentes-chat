import { afterEach, expect, test } from "bun:test";
import { CLI_RELEASES_PROTOCOL, createErrorReporter, type ServerFrame } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import { CLI_PINS } from "@agenteschat/providers/cli-pins";
import {
  CLI_RELEASES_EVENT,
  type CliReleaseSettings,
  checkCliReleases,
  createMachineHub,
  effectivePins,
  failureRise,
  MACHINE_CONTROL_TOPIC,
  type MachineHub,
  RELEASE_CLIS,
  releaseTurns,
  reportCliFailure,
  setCliReleaseState,
  WATCH_TURNS,
  watchedReleases,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { fakeRunner, pairMachine, RUNNER } from "./machine-fixtures";

/*
 * ADR 0327: the coding CLIs follow their vendors' releases. A new one goes to every computer once its hashes are
 * confirmed, with no canary or soak; every failure on the way, and a rise in failed turns after, is an error report
 * tagged with the CLI, version and stage. A computer is never sent a pin older than the code's; its runner never takes
 * one older than the copy it has (`apps/server/test/runner/cli-copies.test.ts`).
 */

let f: Fixture;
const hubs: MachineHub[] = [];
afterEach(async () => {
  for (const hub of hubs.splice(0)) await hub.stop();
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const HEX = "b".repeat(64);
const CLAUDE = "https://downloads.claude.ai/claude-code-releases";
const NEW = "9.0.0";
const HOUR = 3600_000;

const settings = (over: Partial<CliReleaseSettings> = {}): CliReleaseSettings => ({
  on: true,
  channel: "stable",
  ...over,
});

/** The vendors: Claude Code at `NEW`; every other CLI's site down (its read fails and it is left as it was). */
function vendors(routes: Record<string, unknown> = {}) {
  const all: Record<string, unknown> = {
    [`${CLAUDE}/stable`]: NEW,
    [`${CLAUDE}/${NEW}/manifest.json`]: {
      platforms: Object.fromEntries(Object.keys(CLI_PINS.claude.builds).map((p) => [p, { checksum: HEX }])),
    },
    ...routes,
  };
  return (async (input: string | URL) => {
    const body = all[String(input)];
    if (body === undefined) return new Response("down", { status: 503 });
    if (body instanceof Uint8Array) return new Response(body);
    return new Response(typeof body === "string" ? body : JSON.stringify(body));
  }) as unknown as typeof fetch;
}

/** Cursor's site at a version newer than its pin: its installer names it, every build the same bytes. */
function cursorSite() {
  const version = "2099.01.01-abcdef0";
  const bytes = new TextEncoder().encode("cursor build");
  const routes: Record<string, unknown> = {
    "https://cursor.com/install": `https://downloads.cursor.com/lab/${version}/linux/x64/agent-cli-package.tar.gz`,
  };
  for (const where of ["darwin/arm64", "darwin/x64", "linux/x64", "linux/arm64"]) {
    routes[`https://downloads.cursor.com/lab/${version}/${where}/agent-cli-package.tar.gz`] = bytes;
  }
  for (const cpu of ["x64", "arm64"]) {
    routes[`https://downloads.cursor.com/lab/${version}/windows/${cpu}/agent-cli-package.zip`] = bytes;
  }
  return { version, routes };
}

type Report = { message: string; level?: string; fingerprint?: string[]; tags: Record<string, unknown> };

/**
 * The error reports: `alerts`, the errors but a vendor's not read for two days (`unread`); each failed read's warning
 * (every CLI's but Claude Code's vendor is down here) is in `reports` alone.
 */
function recorder() {
  const reports: Report[] = [];
  const alerts: string[] = [];
  const unread: string[] = [];
  const capture = (e: unknown, tags: Record<string, unknown> = {}): undefined => {
    const { message, level, fingerprint } = e as Error & Omit<Report, "message" | "tags">;
    reports.push({ message, level, fingerprint, tags });
    if (level !== "warning") (message.includes("hasn't been read") ? unread : alerts).push(message);
  };
  return { alerts, unread, reports, errors: { capture, flush: async () => true } };
}

async function check(now: number, over: Partial<CliReleaseSettings> = {}, routes: Record<string, unknown> = {}) {
  const r = recorder();
  const out = await checkCliReleases({
    db: f.db,
    pubsub: f.pubsub,
    settings: settings(over),
    fetch: vendors(routes),
    errors: r.errors,
    now: () => now,
  });
  return { ...out, alerts: r.alerts, unread: r.unread, reports: r.reports };
}

/** Claude Code's vendor at `version`. */
const claudeAt = (version: string) => ({
  [`${CLAUDE}/stable`]: version,
  [`${CLAUDE}/${version}/manifest.json`]: {
    platforms: Object.fromEntries(Object.keys(CLI_PINS.claude.builds).map((p) => [p, { checksum: HEX }])),
  },
});

const release = async (cli = "claude", version = NEW) =>
  (await f.db.select().from(schema.cliReleases).where(eq(schema.cliReleases.version, version))).find(
    (r) => r.cli === cli,
  );

/** `n` ended turns with `cli` at `version`, `failed` of them failed, made at `at`. */
async function turns(version: string, n: number, failed: number, at: number, cli = "claude") {
  for (let i = 0; i < n; i++) {
    await f.db.insert(schema.agentRuns).values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: crypto.randomUUID(),
      triggerMessageId: crypto.randomUUID(),
      trigger: "mention",
      hop: 1,
      status: i < failed ? "failed" : "done",
      cli: `${cli} ${version}`,
      createdAt: new Date(at),
    });
  }
}

test("a new vendor release goes to every computer the hour it is found, with no canary or soak", async () => {
  f = await setup();
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  const found = await check(t0);
  expect(found.found).toEqual([`claude ${NEW}`]);
  expect(found.fleet).toEqual([`claude ${NEW}`]);
  expect(found.alerts).toEqual([]);
  expect(await release()).toMatchObject({ state: "fleet", channel: "stable", confirmedAt: new Date(t0) });
  const rows = await f.db.select().from(schema.cliReleases);
  expect(effectivePins(rows, settings()).pins.claude.version).toBe(NEW);
  // Read again an hour later: nothing new, nothing found twice.
  expect(await check(t0 + HOUR)).toMatchObject({ found: [], fleet: [] });
});

test("a newer release replaces the one every computer has; an older one never comes back", async () => {
  f = await setup();
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  await check(t0);
  const next = await check(t0 + HOUR, {}, claudeAt("9.0.1"));
  expect(next.fleet).toEqual(["claude 9.0.1"]);
  const rows = await f.db.select().from(schema.cliReleases);
  expect(effectivePins(rows, settings()).pins.claude.version).toBe("9.0.1");
  // The vendor's channel moving back finds nothing.
  expect((await check(t0 + 2 * HOUR)).found).toEqual([]);
});

test("a release held by a person: no computer new gets it, and the newest confirmed one below it goes instead", async () => {
  f = await setup();
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  const pin = CLI_PINS.claude;
  // Left by the canary of before: two confirmed canaries.
  for (const version of [NEW, "9.0.1"]) {
    await f.db.insert(schema.cliReleases).values({
      cli: "claude",
      version,
      channel: "stable",
      builds: pin.builds as Record<string, unknown>,
      foundAt: new Date(t0),
      state: "canary",
      stateAt: new Date(t0),
      confirmedAt: new Date(t0),
    });
  }
  await setCliReleaseState({ db: f.db, pubsub: f.pubsub }, "claude", "9.0.1", "held");
  const out = await check(t0 + HOUR, {}, claudeAt("9.0.1"));
  expect(out.fleet).toEqual([`claude ${NEW}`]);
  const rows = await f.db.select().from(schema.cliReleases);
  expect(effectivePins(rows, settings()).pins.claude.version).toBe(NEW);
});

test("canaries left from before: the newest goes to every computer, the older are replaced", async () => {
  f = await setup();
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  for (const version of [NEW, "9.0.1"]) {
    await f.db.insert(schema.cliReleases).values({
      cli: "claude",
      version,
      channel: "stable",
      builds: CLI_PINS.claude.builds as Record<string, unknown>,
      foundAt: new Date(t0),
      state: "canary",
      stateAt: new Date(t0),
      confirmedAt: new Date(t0),
    });
  }
  const out = await check(t0 + HOUR, {}, claudeAt("9.0.1"));
  expect(out.fleet).toEqual(["claude 9.0.1"]);
  expect(await release()).toMatchObject({ state: "replaced" });
  expect(await release("claude", "9.0.1")).toMatchObject({ state: "fleet" });
});

test("a release the code's pin caught up with goes nowhere and raises no alert", async () => {
  f = await setup();
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  const pin = CLI_PINS.claude;
  await f.db.insert(schema.cliReleases).values({
    cli: "claude",
    version: pin.version,
    channel: "stable",
    builds: pin.builds as Record<string, unknown>,
    foundAt: new Date(t0),
    state: "canary",
    stateAt: new Date(t0),
    confirmedAt: new Date(t0),
  });
  const late = await check(t0 + 49 * HOUR, {}, { [`${CLAUDE}/stable`]: undefined });
  expect(late.alerts).toEqual([]);
  expect(late.fleet).toEqual([]);
  expect(await release("claude", pin.version)).toMatchObject({ state: "replaced", alertedAt: null });
});

test("a release every computer has that then fails more: one error report tagged with its stage, computers keep it", async () => {
  f = await setup();
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  await turns("2.1.0", 40, 2, t0 - HOUR);
  await check(t0);
  await turns(NEW, WATCH_TURNS, 10, t0 + HOUR);
  expect(watchedReleases(await f.db.select().from(schema.cliReleases), t0 + 2 * HOUR).map((r) => r.version)).toEqual([
    NEW,
  ]);
  const rise = await check(t0 + 2 * HOUR);
  expect(rise.alerts).toHaveLength(1);
  expect(rise.alerts[0]).toContain("went to every computer and fails more often since: 10 of 20 turns with it failed");
  expect(rise.reports.find((r) => r.message === rise.alerts[0])).toMatchObject({
    level: "error",
    fingerprint: ["cli_release", "turn", "claude", "error", NEW],
    tags: { cli: "claude", cli_version: NEW, cli_stage: "turn" },
  });
  expect(await release()).toMatchObject({ state: "fleet" });
  expect((await check(t0 + 3 * HOUR)).alerts).toEqual([]);
  // Past its 7 days it is no longer watched.
  expect(watchedReleases(await f.db.select().from(schema.cliReleases), t0 + 8 * 24 * HOUR)).toEqual([]);
});

test("a rise is seen against the 7 days before the release, when every computer moved at once", async () => {
  f = await setup();
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  await turns("2.1.0", 100, 5, t0 - 6 * 24 * HOUR);
  // Neither counts: older than the 7 days before, and made on an old version after the release went out.
  await turns("2.0.0", 30, 30, t0 - 8 * 24 * HOUR);
  await check(t0);
  await turns("2.1.0", 5, 5, t0 + HOUR);
  await turns(NEW, 50, 10, t0 + HOUR);
  const now = t0 + 2 * HOUR;
  expect(await releaseTurns(f.db, "claude", NEW, new Date(t0), now)).toEqual({
    runs: 50,
    failed: 10,
    baseRuns: 100,
    baseFailed: 5,
  });
  // 5% before, 20% since: under the one in four that stands with nothing to compare.
  const rise = await check(now);
  expect(rise.alerts).toHaveLength(1);
  expect(rise.alerts[0]).toContain("10 of 50 turns with it failed, 5 of 100 with the versions before it");
  // Its last day watched still reads the whole 7 days before it.
  expect(await releaseTurns(f.db, "claude", NEW, new Date(t0), t0 + 7 * 24 * HOUR)).toMatchObject({ baseRuns: 100 });
});

test("a vendor that goes back below what every computer is sent: one warning each time it does", async () => {
  f = await setup();
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  const withdrawn = (out: Awaited<ReturnType<typeof check>>) =>
    out.reports.filter((r) => r.tags.cli_stage === "withdrawn");
  expect(withdrawn(await check(t0))).toEqual([]);
  const back = await check(t0 + HOUR, {}, claudeAt("8.9.9"));
  expect(withdrawn(back)).toEqual([
    {
      message: `claude's vendor went back to 8.9.9, and every computer is still sent ${NEW}. Holding it stops it reaching more; computers that have it keep it.`,
      level: "warning",
      fingerprint: ["cli_release", "withdrawn", "claude", "warning", NEW],
      tags: { cli: "claude", cli_version: NEW, cli_stage: "withdrawn" },
    },
  ]);
  expect(await release()).toMatchObject({ state: "fleet", alertedAt: null });
  expect(withdrawn(await check(t0 + 2 * HOUR, {}, claudeAt("8.9.9")))).toEqual([]);
  // Offered again, then taken back again: told again.
  expect(withdrawn(await check(t0 + 3 * HOUR))).toEqual([]);
  expect(withdrawn(await check(t0 + 4 * HOUR, {}, claudeAt("8.9.9")))).toHaveLength(1);
  // The server's own move to a channel that is behind isn't the vendor's.
  await check(t0 + 5 * HOUR);
  const latest = { ...claudeAt("8.9.9"), [`${CLAUDE}/latest`]: "8.9.9" };
  expect(withdrawn(await check(t0 + 6 * HOUR, { channel: "latest" }, latest))).toEqual([]);
  // Held: no computer new gets it, so there is nothing left to tell.
  await setCliReleaseState({ db: f.db, pubsub: f.pubsub }, "claude", NEW, "held");
  expect(withdrawn(await check(t0 + 7 * HOUR, {}, claudeAt("8.9.9")))).toEqual([]);
});

test("a vendor behind the code's own pin is no withdrawal", async () => {
  f = await setup();
  const out = await check(Date.parse("2026-12-01T00:00:00Z"), {}, claudeAt("1.0.0"));
  expect(out.reports.filter((r) => r.tags.cli === "claude")).toEqual([]);
});

test("a withdrawal is seen for a CLI hashed here too, whose older builds are never downloaded", async () => {
  f = await setup();
  const { version, routes } = cursorSite();
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  await check(t0, {}, routes);
  await check(t0 + HOUR, {}, routes);
  expect(await release("cursor", version)).toMatchObject({ state: "fleet" });
  const older = "2098.01.01-abcdef0";
  const back = await check(
    t0 + 2 * HOUR,
    {},
    {
      "https://cursor.com/install": `https://downloads.cursor.com/lab/${older}/linux/x64/agent-cli-package.tar.gz`,
    },
  );
  expect(back.reports.filter((r) => r.tags.cli === "cursor").map((r) => r.message)).toEqual([
    expect.stringContaining(`cursor's vendor went back to ${older}, and every computer is still sent ${version}`),
  ]);
});

test("an unconfirmed release below what every computer has is replaced; a hold of the newer one brings it back", async () => {
  f = await setup();
  const { version, routes } = cursorSite();
  const newer = "2099.01.02-abcdef0";
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  await check(t0, {}, routes);
  await f.db.insert(schema.cliReleases).values({
    cli: "cursor",
    version: newer,
    channel: "stable",
    builds: CLI_PINS.cursor.builds as Record<string, unknown>,
    foundAt: new Date(t0),
    state: "canary",
    stateAt: new Date(t0),
    confirmedAt: new Date(t0),
  });
  expect((await check(t0 + 10 * 60_000, {}, routes)).fleet).toEqual([`cursor ${newer}`]);
  expect(await release("cursor", version)).toMatchObject({ state: "replaced", confirmedAt: null });
  // Below what every computer has it is neither downloaded again nor told of, however long.
  expect((await check(t0 + 50 * HOUR, {}, routes)).alerts).toEqual([]);
  expect(await release("cursor", version)).toMatchObject({ state: "replaced", confirmedAt: null });
  // Held: the one below it goes instead, once its second download matched.
  await setCliReleaseState({ db: f.db, pubsub: f.pubsub }, "cursor", newer, "held");
  const at = t0 + 51 * HOUR;
  expect((await check(at, {}, routes)).fleet).toEqual([`cursor ${version}`]);
  expect(await release("cursor", version)).toMatchObject({ state: "fleet", confirmedAt: new Date(at) });
});

test("each failed read is a warning; a vendor not read for two days: one error per CLI, again two days later", async () => {
  f = await setup();
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  const down = { [`${CLAUDE}/stable`]: undefined };
  const first = await check(t0, {}, down);
  expect(first.reports.find((r) => r.tags.cli === "claude")).toMatchObject({
    level: "warning",
    fingerprint: ["cli_release", "read", "claude", "warning"],
    tags: { cli: "claude", cli_stage: "read" },
  });
  expect(first.reports.filter((r) => r.level === "warning")).toHaveLength(RELEASE_CLIS.length);
  expect((await check(t0 + 47 * HOUR, {}, down)).unread).toEqual([]);
  const late = await check(t0 + 48 * HOUR, {}, down);
  expect(late.unread).toHaveLength(RELEASE_CLIS.length);
  expect(late.unread.find((a) => a.includes("claude's vendor release"))).toContain("HTTP 503");
  // The error is a group of its own, not one more event of the hourly warnings'.
  expect(late.reports.find((r) => r.tags.cli === "claude" && r.level === "error")?.fingerprint).toEqual([
    "cli_release",
    "read",
    "claude",
    "error",
  ]);
  expect((await check(t0 + 49 * HOUR, {}, down)).unread).toEqual([]);
  expect((await check(t0 + 97 * HOUR, {}, down)).unread).toHaveLength(RELEASE_CLIS.length);
  // Claude Code read again: no alert for it; the others' keep coming every two days.
  const after = await check(t0 + 146 * HOUR);
  expect(after.unread).toHaveLength(RELEASE_CLIS.length - 1);
  expect(after.unread.some((a) => a.includes("claude's"))).toBe(false);
});

test("a build hashed here waits for a second download that matches; a mismatch is held at once with an alert", async () => {
  f = await setup();
  const { version, routes } = cursorSite();
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  await check(t0, {}, routes);
  expect(await release("cursor", version)).toMatchObject({ state: "canary", confirmedAt: null });
  // Too soon for the second download.
  await check(t0 + 10 * 60_000, {}, routes);
  expect((await release("cursor", version))?.confirmedAt).toBeNull();

  const changed = {
    ...routes,
    [`https://downloads.cursor.com/lab/${version}/linux/x64/agent-cli-package.tar.gz`]: new TextEncoder().encode("x"),
  };
  const tofu = await check(t0 + 31 * 60_000, {}, changed);
  expect(tofu.alerts).toHaveLength(1);
  expect(tofu.alerts[0]).toContain("didn't match the first");
  expect(tofu.reports.find((r) => r.message === tofu.alerts[0])?.tags).toMatchObject({
    cli: "cursor",
    cli_version: version,
    cli_stage: "checksum",
  });
  const mismatch = await release("cursor", version);
  expect(mismatch).toMatchObject({ state: "held", confirmedAt: null });
  expect(mismatch?.reason).toContain("didn't match");
  const rows = await f.db.select().from(schema.cliReleases);
  expect(effectivePins(rows, settings()).pins.cursor).toEqual(CLI_PINS.cursor);

  // A mismatch is final: not downloaded again, even if the bytes are back, and alerted once.
  expect((await check(t0 + 2 * HOUR, {}, routes)).alerts).toEqual([]);
  expect((await release("cursor", version))?.confirmedAt).toBeNull();
});

test("a build hashed here that downloads the same 30 minutes later goes to every computer", async () => {
  f = await setup();
  const { version, routes } = cursorSite();
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  await check(t0, {}, routes);
  expect(effectivePins(await f.db.select().from(schema.cliReleases), settings()).pins.cursor).toEqual(CLI_PINS.cursor);
  const out = await check(t0 + 31 * 60_000, {}, routes);
  expect(out.fleet).toContain(`cursor ${version}`);
  expect(await release("cursor", version)).toMatchObject({ state: "fleet", confirmedAt: new Date(t0 + 31 * 60_000) });
  const rows = await f.db.select().from(schema.cliReleases);
  expect(effectivePins(rows, settings()).pins.cursor.version).toBe(version);
});

test("a second download that can't be made is a warning, and the release waits for the next hour", async () => {
  f = await setup();
  const { version, routes } = cursorSite();
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  await check(t0, {}, routes);
  const gone = {
    ...routes,
    [`https://downloads.cursor.com/lab/${version}/linux/x64/agent-cli-package.tar.gz`]: undefined,
  };
  const out = await check(t0 + 31 * 60_000, {}, gone);
  expect(out.reports.find((r) => r.tags.cli_stage === "confirm")).toMatchObject({
    level: "warning",
    tags: { cli: "cursor", cli_version: version },
  });
  expect(await release("cursor", version)).toMatchObject({ state: "canary", confirmedAt: null });
});

test("a hold made while the job runs stands: the job changes, counts and tells nothing for that release", async () => {
  f = await setup();
  const { version, routes } = cursorSite();
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  await check(t0, {}, routes);
  let land = () => {};
  const pending = new Promise<void>((done) => {
    land = done;
  });
  let downloading = () => {};
  const started = new Promise<void>((done) => {
    downloading = done;
  });
  const site = vendors(routes);
  const told: unknown[] = [];
  f.pubsub.subscribe(MACHINE_CONTROL_TOPIC, (m) => void told.push(m));
  const job = checkCliReleases({
    db: f.db,
    pubsub: f.pubsub,
    settings: settings(),
    now: () => t0 + 31 * 60_000,
    fetch: (async (input: string | URL) => {
      if (String(input).includes("agent-cli-package")) {
        downloading();
        await pending;
      }
      return site(input);
    }) as unknown as typeof fetch,
  });
  await started;
  await setCliReleaseState({ db: f.db, pubsub: f.pubsub }, "cursor", version, "held");
  told.length = 0;
  land();
  const out = await job;
  expect(out).toEqual({ found: [], fleet: [], held: [] });
  expect(await release("cursor", version)).toMatchObject({ state: "held", confirmedAt: null });
  expect(told).toEqual([]);
});

test("every computer's pins: the newest release every computer has, never below the code's", async () => {
  f = await setup();
  const at = new Date();
  const row = (version: string, state: "canary" | "fleet" | "held" | "replaced", confirmed = true) => ({
    cli: "claude",
    version,
    channel: "stable",
    builds: CLI_PINS.claude.builds as Record<string, unknown>,
    foundAt: at,
    state,
    stateAt: at,
    confirmedAt: confirmed ? at : null,
    reason: null,
    alertedAt: null,
  });
  const older = { ...row("0.100.0", "fleet"), cli: "codex", builds: CLI_PINS.codex.builds as Record<string, unknown> };
  const rows = [
    row("9.0.0", "fleet"),
    row("9.0.5", "replaced"),
    row("9.1.0", "held"),
    row("9.2.0", "canary", false),
    older,
  ];

  const fleet = effectivePins(rows, settings());
  expect(fleet.pins.claude.version).toBe("9.0.0");
  expect(fleet.pins.codex).toEqual(CLI_PINS.codex);
  expect(fleet.released).toEqual(["claude"]);

  // Held after it reached every computer: no computer new gets it; one that has it keeps it (its runner's rule).
  const heldFleet = effectivePins([row("9.0.0", "held")], settings());
  expect(heldFleet.pins.claude).toEqual(CLI_PINS.claude);

  // Off: the code's pins alone, nothing released.
  expect(effectivePins(rows, settings({ on: false }))).toEqual({ pins: { ...CLI_PINS }, released: [] });
});

test("connected computers are sent their pins at hello, and again when a release changes state", async () => {
  f = await setup();
  const hub = createMachineHub({
    db: f.db,
    pubsub: f.pubsub,
    replicaId: "replica-a",
    cliReleases: settings(),
  });
  hubs.push(hub);
  const paired = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { ...RUNNER, exec: true });
  const runner = fakeRunner(hub);
  await runner.hello(paired.token, { protocol: Math.max(RUNNER.protocol, CLI_RELEASES_PROTOCOL) });
  const pinFrames = () =>
    runner.sent.filter((s) => s.type === "clis.pins") as Extract<ServerFrame, { type: "clis.pins" }>[];
  expect(pinFrames()).toHaveLength(1);
  expect(pinFrames()[0]).toMatchObject({ pins: { claude: { version: CLI_PINS.claude.version } }, released: [] });

  const events: unknown[] = [];
  f.pubsub.subscribe(MACHINE_CONTROL_TOPIC, (e) => events.push(e));
  await check(Date.now());
  expect(events).toContainEqual({ type: CLI_RELEASES_EVENT });
  await new Promise((done) => setTimeout(done, 20));
  expect(pinFrames().at(-1)).toMatchObject({ pins: { claude: { version: NEW } }, released: ["claude"] });
});

test("a runner that would take a lower pin later is sent the code's pins alone", async () => {
  f = await setup();
  await check(Date.now());
  const hub = createMachineHub({
    db: f.db,
    pubsub: f.pubsub,
    replicaId: "replica-a",
    cliReleases: settings(),
  });
  hubs.push(hub);
  const paired = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { ...RUNNER, exec: true });
  const runner = fakeRunner(hub);
  await runner.hello(paired.token, { protocol: CLI_RELEASES_PROTOCOL - 1 });
  const frame = runner.sent.find((s) => s.type === "clis.pins") as Extract<ServerFrame, { type: "clis.pins" }>;
  expect(frame).toMatchObject({ pins: { claude: { version: CLI_PINS.claude.version } }, released: [] });
});

test("a computer's failed download is an error report tagged with the CLI, version and stage", async () => {
  f = await setup();
  const r = recorder();
  const hub = createMachineHub({
    db: f.db,
    pubsub: f.pubsub,
    replicaId: "replica-a",
    cliReleases: settings(),
    errors: r.errors,
  });
  hubs.push(hub);
  const paired = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { ...RUNNER, exec: true });
  const runner = fakeRunner(hub);
  await runner.hello(paired.token, { protocol: Math.max(RUNNER.protocol, CLI_RELEASES_PROTOCOL) });
  await runner.frame({
    type: "cli.fetch",
    cli: "claude",
    fetch: { state: "failed", version: NEW, reason: "hash_mismatch" },
  });
  await runner.frame({
    type: "cli.fetch",
    cli: "codex",
    fetch: { state: "failed", version: "0.200.0", reason: "offline" },
  });
  await runner.frame({ type: "cli.fetch", cli: "claude", fetch: { state: "ready", version: NEW } });
  expect(r.reports).toEqual([
    {
      message: `claude ${NEW}: hash_mismatch on computer ${paired.machineId}`,
      level: "error",
      fingerprint: ["cli_release", "checksum", "claude", "error"],
      tags: expect.objectContaining({
        cli: "claude",
        cli_version: NEW,
        cli_stage: "checksum",
        machine_id: paired.machineId,
      }),
    },
    {
      message: `codex 0.200.0: offline on computer ${paired.machineId}`,
      level: "warning",
      fingerprint: ["cli_release", "download", "codex", "warning"],
      tags: expect.objectContaining({ cli: "codex", cli_version: "0.200.0", cli_stage: "download" }),
    },
  ]);
});

test("one version failing on several computers in a row reaches the error server once for each", async () => {
  f = await setup();
  const sent: string[] = [];
  const errors = await createErrorReporter({
    dsn: "https://key@errors.example.com/1",
    environment: "test",
    release: "test",
    runtime: { name: "bun" },
    fetch: (async (_url: unknown, init: { body: string }) => {
      sent.push(init.body);
      return new Response("{}");
    }) as unknown as typeof fetch,
  });
  const hub = createMachineHub({
    db: f.db,
    pubsub: f.pubsub,
    replicaId: "replica-a",
    cliReleases: settings(),
    errors,
  });
  hubs.push(hub);
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) {
    const paired = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { ...RUNNER, exec: true });
    const runner = fakeRunner(hub);
    await runner.hello(paired.token, { protocol: Math.max(RUNNER.protocol, CLI_RELEASES_PROTOCOL) });
    await runner.frame({
      type: "cli.fetch",
      cli: "claude",
      fetch: { state: "failed", version: NEW, reason: "hash_mismatch" },
    });
    ids.push(paired.machineId);
  }
  await errors.flush(2000);
  expect(sent).toHaveLength(3);
  for (const [i, id] of ids.entries()) expect(sent[i]).toContain(`hash_mismatch on computer ${id}`);
  // One group for them all.
  const groups = sent.map((body) => JSON.stringify(JSON.parse(body.split("\n")[2] ?? "{}").fingerprint));
  expect(new Set(groups).size).toBe(1);
});

test("reports group by level, and by version only where a release is told of once", () => {
  const r = recorder();
  reportCliFailure(r.errors, "turn", "claude", "9.0.0", "a rise");
  reportCliFailure(r.errors, "turn", "claude", "9.0.1", "a rise");
  reportCliFailure(r.errors, "download", "claude", "9.0.0", "failed");
  reportCliFailure(r.errors, "download", "claude", "9.0.1", "offline", { level: "warning" });
  expect(r.reports.map((x) => x.fingerprint?.slice(1))).toEqual([
    ["turn", "claude", "error", "9.0.0"],
    ["turn", "claude", "error", "9.0.1"],
    ["download", "claude", "error"],
    ["download", "claude", "warning"],
  ]);
});

test("a rise is half again the failures before and 5 points more, or one turn in four with too few to compare", () => {
  expect(failureRise({ runs: 19, failed: 19, baseRuns: 100, baseFailed: 0 })).toBe(false);
  expect(failureRise({ runs: 20, failed: 2, baseRuns: 100, baseFailed: 10 })).toBe(false);
  expect(failureRise({ runs: 20, failed: 5, baseRuns: 100, baseFailed: 10 })).toBe(true);
  expect(failureRise({ runs: 20, failed: 5, baseRuns: 5, baseFailed: 0 })).toBe(false);
  expect(failureRise({ runs: 20, failed: 6, baseRuns: 5, baseFailed: 0 })).toBe(true);
});
