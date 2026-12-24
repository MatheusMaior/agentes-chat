import type { CliFetchFailure, ErrorReporter, PubSub, ReportedError } from "@agenteschat/adapters";
import { and, type Database, eq, rowsOf, schema, sql } from "@agenteschat/db";
import { CLI_PINS, type CliPin, type CliPins, type PinCli, parseCliPins } from "@agenteschat/providers/cli-pins";
import {
  type CliChannel,
  type CliRelease,
  HASHED_HERE,
  hashesHold,
  isNewerVersion,
  readCliRelease,
} from "@agenteschat/providers/cli-releases";
import { ConflictError, NotFoundError } from "./errors";
import { MACHINE_CONTROL_TOPIC } from "./machines";
import { claimSweep } from "./server-tasks";

/**
 * The coding CLIs follow their vendors' releases (ADR 0327): `clis.releases` finds a release newer than every pin
 * known and, once its hashes are confirmed, sends it to every computer (`fleet`), with no canary or soak. A failure
 * anywhere on the way, and a rise in failed turns after, is an error report (`cli_stage`), and a person may hold it.
 * `effectivePins` is what a computer is sent: never older than the code's pins. A runner never takes a pin older than
 * the copy it has (`CLI_RELEASES_PROTOCOL`), so a hold or a lower pin only stops a release from spreading.
 */

export interface CliReleaseSettings {
  on: boolean;
  channel: CliChannel;
}

/** Git for Windows thinks for no agent: no turn could prove a release of it, so it stays on the code's pin. */
export const RELEASE_CLIS: readonly PinCli[] = [
  "claude",
  "codex",
  "cursor",
  "opencode",
  "grok",
  "antigravity",
  "devin",
];
/** Turns with a release before its failures count as a rise. */
export const WATCH_TURNS = 20;
/** A build hashed here is downloaded again this long after, and only sent once both hashes match. */
export const CONFIRM_AFTER_MS = 30 * 60_000;
/** A release still not confirmed by its second download this long after it was found: one alert. */
export const UNCONFIRMED_ALERT_MS = 48 * 3600_000;
/** A CLI whose vendor release can't be read this long: one alert, and one more each time as long again passes. */
export const UNREAD_ALERT_MS = 48 * 3600_000;
/**
 * A release that reached every computer is watched for a rise this long after, against the other versions' turns this
 * long before: a count never reads further back than the two together.
 */
export const TURNS_WINDOW_MS = 7 * 24 * 3600_000;
export const CLI_RELEASES_JOB = "clis.releases";
/** What each replica's machine hub hears when a release changed state: it sends its computers their pins again. */
export const CLI_RELEASES_EVENT = "clis.releases";

export type CliReleaseRow = typeof schema.cliReleases.$inferSelect;

/** `server_tasks`' row of when `cli`'s vendor release was last read, or first failed to be with none read before. */
const readKey = (cli: PinCli) => `clis.read:${cli}`;

const pinOf = (row: CliReleaseRow): CliPin | undefined =>
  parseCliPins({ [row.cli]: { version: row.version, builds: row.builds } })?.[row.cli as PinCli];

/** Per CLI, the newest release that went to every computer, while it is still watched for a rise in failed turns. */
export const watchedReleases = (rows: readonly CliReleaseRow[], now = Date.now()) => {
  const newest = new Map<string, CliReleaseRow>();
  for (const r of rows) {
    const had = newest.get(r.cli);
    if (r.state === "fleet" && (!had || isNewerVersion(r.version, had.version))) newest.set(r.cli, r);
  }
  return [...newest.values()].filter((r) => now - r.stateAt.getTime() < TURNS_WINDOW_MS);
};

/**
 * The pins every computer is sent, and the CLIs whose pin came from a release (a system-mode runner fetches past its
 * image for those alone): the newest `fleet` release over the code's pin. A held release goes to no computer new; one
 * that has it keeps it, since its runner never takes an older pin.
 */
export function effectivePins(
  rows: readonly CliReleaseRow[],
  settings: CliReleaseSettings | undefined,
): { pins: CliPins; released: PinCli[] } {
  const pins: CliPins = { ...CLI_PINS };
  const released = new Set<PinCli>();
  if (!settings?.on) return { pins, released: [] };
  for (const row of rows) {
    const cli = row.cli as PinCli;
    if (!RELEASE_CLIS.includes(cli) || !row.confirmedAt || row.state !== "fleet") continue;
    if (!isNewerVersion(row.version, pins[cli].version)) continue;
    const pin = pinOf(row);
    if (!pin) continue;
    pins[cli] = pin;
    released.add(cli);
  }
  return { pins, released: [...released] };
}

/** What a machine image installs (`GET /api/machines/cli-pins`). */
export const fleetPins = (rows: readonly CliReleaseRow[], settings: CliReleaseSettings | undefined) =>
  effectivePins(rows, settings).pins;

/**
 * The releases' rows, read again at most every `ttlMs` or after `forget` (a release changed state). A failed read
 * isn't kept: sending the code's pins instead would move computers back.
 */
export function cliReleaseRows(db: Database, ttlMs = 5 * 60_000) {
  let kept: { rows: Promise<CliReleaseRow[]>; at: number } | null = null;
  return {
    rows(): Promise<CliReleaseRow[]> {
      if (!kept || Date.now() - kept.at > ttlMs) {
        const entry = { rows: Promise.resolve(db.select().from(schema.cliReleases)), at: Date.now() };
        entry.rows.catch(() => {
          if (kept === entry) kept = null;
        });
        kept = entry;
      }
      return kept.rows;
    },
    forget() {
      kept = null;
    },
  };
}

export interface ReleaseTurns {
  runs: number;
  failed: number;
  /** The same CLI's other versions in the `TURNS_WINDOW_MS` before the release went out. */
  baseRuns: number;
  baseFailed: number;
}

/**
 * Whether a release fails more than the versions before it, once it ran `WATCH_TURNS`: by half again and 5 points
 * more, or past one turn in four when too few turns ran before it to compare.
 */
export function failureRise(t: ReleaseTurns): boolean {
  if (t.runs < WATCH_TURNS) return false;
  const rate = t.failed / t.runs;
  // ponytail: fixed margins; a test of two proportions if releases are ever watched by the thousand turns.
  if (t.baseRuns < WATCH_TURNS) return rate > 0.25;
  return rate > (t.baseFailed / t.baseRuns) * 1.5 + 0.05;
}

/**
 * The turns that ended with `cli` (`agent_runs.cli`, `<cli> <version>`): at `version` since `since`, when it went to
 * every computer (no further back than `TURNS_WINDOW_MS` before `now`), and at any other version in the
 * `TURNS_WINDOW_MS` before `since`. Not the others' since: every computer moves within the hour, so too few are left
 * on them to compare with.
 */
export async function releaseTurns(
  db: Database,
  cli: string,
  version: string,
  since: Date,
  now = Date.now(),
): Promise<ReleaseTurns> {
  const tag = `${cli} ${version}`;
  const from = new Date(Math.max(since.getTime(), now - TURNS_WINDOW_MS)).toISOString();
  const baseFrom = new Date(since.getTime() - TURNS_WINDOW_MS).toISOString();
  const its = sql`cli = ${tag} and created_at >= ${from}::timestamptz`;
  const base = sql`cli <> ${tag} and created_at < ${since.toISOString()}::timestamptz`;
  const [row] = rowsOf<ReleaseTurns>(
    await db.execute(sql`select
        (count(*) filter (where ${its}))::int as "runs",
        (count(*) filter (where ${its} and status = 'failed'))::int as "failed",
        (count(*) filter (where ${base}))::int as "baseRuns",
        (count(*) filter (where ${base} and status = 'failed'))::int as "baseFailed"
      from agent_runs
      where created_at >= ${baseFrom}::timestamptz and status in ('done', 'failed')
        and cli like ${`${cli} %`}`),
  );
  return row ?? { runs: 0, failed: 0, baseRuns: 0, baseFailed: 0 };
}

export interface CliReleaseDeps {
  db: Database;
  pubsub: PubSub;
  settings: CliReleaseSettings;
  errors?: ErrorReporter;
  log?: {
    info(message: string, data?: Record<string, unknown>): void;
    warn(message: string, data?: Record<string, unknown>): void;
  };
  fetch?: typeof fetch;
  now?: () => number;
}

/** Where on its way to the computers a CLI release failed, as its error reports' `cli_stage` tag says. */
export type CliStage = "read" | "withdrawn" | "confirm" | "checksum" | "download" | "install" | "turn";

/** The stage a runner's failed fetch (`cli.fetch`) failed at. */
export const FETCH_STAGE: Readonly<Record<CliFetchFailure, CliStage>> = {
  offline: "download",
  no_build: "download",
  failed: "download",
  hash_mismatch: "checksum",
  disk_full: "install",
};

/** The stages told once per release: another version's is another group, never an old one's next event. */
const ONCE_PER_RELEASE: ReadonlySet<CliStage> = new Set<CliStage>(["withdrawn", "turn"]);

/**
 * A CLI release's failure as an error report, grouped by its stage, CLI and level (an error never joins its own
 * warnings), and by version where a release is told of once; tags hold the CLI, version and stage. The reporter drops
 * a report whose message is the last one's: what tells two apart (the computer) goes in the message too.
 */
export function reportCliFailure(
  errors: ErrorReporter | undefined,
  stage: CliStage,
  cli: string,
  version: string | undefined,
  message: string,
  extra: { level?: ReportedError["level"]; tags?: Record<string, string | undefined> } = {},
) {
  const level = extra.level ?? "error";
  const error: ReportedError = Object.assign(new Error(message), {
    name: "CliReleaseFailed",
    level,
    fingerprint: ["cli_release", stage, cli, level, ...(version && ONCE_PER_RELEASE.has(stage) ? [version] : [])],
  });
  errors?.capture(error, { cli, cli_version: version, cli_stage: stage, ...extra.tags });
}

/**
 * The hourly job: each CLI's vendor release read, a new one sent to every computer once its hashes are confirmed, and
 * the one every computer has watched for a rise in failed turns. Changes are told to every replica's hub
 * (`CLI_RELEASES_EVENT`), which sends its computers their pins again.
 */
export async function checkCliReleases(
  deps: CliReleaseDeps,
): Promise<{ found: string[]; fleet: string[]; held: string[] }> {
  const out = { found: [] as string[], fleet: [] as string[], held: [] as string[] };
  const { db, settings } = deps;
  if (!settings.on) return out;
  const now = deps.now?.() ?? Date.now();
  const at = new Date(now);
  let changed = false;
  const alert = (stage: CliStage, cli: string, version: string | undefined, message: string, level?: "warning") => {
    reportCliFailure(deps.errors, stage, cli, version, message, level ? { level } : {});
    deps.log?.warn(message, { cli, version });
  };
  const known = await db.select().from(schema.cliReleases);

  for (const cli of RELEASE_CLIS) {
    let newest: CliPin = CLI_PINS[cli];
    for (const row of known) {
      const pin = row.cli === cli && isNewerVersion(row.version, newest.version) ? pinOf(row) : undefined;
      if (pin) newest = pin;
    }
    const channel = cli === "claude" ? settings.channel : "stable";
    let release: CliRelease;
    try {
      release = await readCliRelease(cli, {
        channel,
        known: newest,
        ...(deps.fetch ? { fetch: deps.fetch } : {}),
      });
    } catch (error) {
      // Each failed read is a warning (one group per CLI); two days of them, an error.
      alert("read", cli, undefined, `couldn't read ${cli}'s vendor release: ${String(error)}`, "warning");
      await db
        .insert(schema.serverTasks)
        .values({ name: readKey(cli), ranAt: at })
        .onConflictDoNothing();
      const [read] = await db
        .select({ at: schema.serverTasks.ranAt })
        .from(schema.serverTasks)
        .where(eq(schema.serverTasks.name, readKey(cli)));
      if (read && now - read.at.getTime() >= UNREAD_ALERT_MS) {
        if (await claimSweep(db, `clis.unread:${cli}`, UNREAD_ALERT_MS, at)) {
          alert(
            "read",
            cli,
            undefined,
            `${cli}'s vendor release hasn't been read for two days (${String(error)}); its computers stay on what they have.`,
          );
        }
      }
      continue;
    }
    await db
      .insert(schema.serverTasks)
      .values({ name: readKey(cli), ranAt: at })
      .onConflictDoUpdate({ target: schema.serverTasks.name, set: { ranAt: at } });
    // The release every computer is sent, and the vendor's channel now below it: the vendor took it back. Only a
    // person's hold stops it, so they are told, once each time. A server moved to another channel isn't that.
    const sent = known
      .filter((r) => r.cli === cli && r.state === "fleet" && isNewerVersion(r.version, CLI_PINS[cli].version))
      .reduce<CliReleaseRow | undefined>((a, r) => (a && !isNewerVersion(r.version, a.version) ? a : r), undefined);
    if (sent?.channel === channel) {
      const offered = release.behind ?? release.version;
      const name = `clis.withdrawn:${cli}:${sent.version}`;
      if (!isNewerVersion(sent.version, offered)) {
        await db.delete(schema.serverTasks).where(eq(schema.serverTasks.name, name));
      } else {
        const first = await db
          .insert(schema.serverTasks)
          .values({ name, ranAt: at })
          .onConflictDoNothing()
          .returning({ name: schema.serverTasks.name });
        if (first.length) {
          alert(
            "withdrawn",
            cli,
            sent.version,
            `${cli}'s vendor went back to ${offered}, and every computer is still sent ${sent.version}. Holding it stops it reaching more; computers that have it keep it.`,
            "warning",
          );
        }
      }
    }
    if (!isNewerVersion(release.version, newest.version)) continue;
    // A vendor's own hash is confirmed at once; one taken here waits for its second download (below).
    const confirmed = !HASHED_HERE.has(cli);
    const added = await db
      .insert(schema.cliReleases)
      .values({
        cli,
        version: release.version,
        channel,
        builds: release.builds as Record<string, unknown>,
        foundAt: at,
        state: "canary",
        stateAt: at,
        confirmedAt: confirmed ? at : null,
      })
      .onConflictDoNothing()
      .returning({ cli: schema.cliReleases.cli });
    if (added.length) out.found.push(`${cli} ${release.version}`);
  }

  const all = await db.select().from(schema.cliReleases);
  // Only from the state read: a person's hold or promotion made while the job ran (`setCliReleaseState`) stands, and
  // the job counts, alerts and tells nothing for a row it didn't change.
  const set = async (row: CliReleaseRow, values: Partial<CliReleaseRow>) => {
    const done = await db
      .update(schema.cliReleases)
      .set(values)
      .where(
        and(
          eq(schema.cliReleases.cli, row.cli),
          eq(schema.cliReleases.version, row.version),
          eq(schema.cliReleases.state, row.state),
        ),
      )
      .returning({ cli: schema.cliReleases.cli });
    if (done.length) Object.assign(row, values);
    return done.length > 0;
  };
  for (const cli of RELEASE_CLIS) {
    const rows = all.filter((r) => r.cli === cli);
    const floorOf = () =>
      rows
        .filter((r) => r.state === "fleet")
        .reduce((v, r) => (isNewerVersion(r.version, v) ? r.version : v), CLI_PINS[cli].version);
    // Newest first, each above what every computer has: the newest confirmed one goes to every computer.
    const before = floorOf();
    const waiting = rows
      .filter((r) => (r.state === "canary" || r.state === "replaced") && isNewerVersion(r.version, before))
      .sort((a, b) => (isNewerVersion(a.version, b.version) ? -1 : 1));
    for (const row of waiting) {
      const name = `${row.cli} ${row.version}`;
      if (!row.confirmedAt) {
        const pin = pinOf(row);
        if (pin && now - row.foundAt.getTime() >= CONFIRM_AFTER_MS) {
          const holds = await hashesHold(pin, deps.fetch).catch((error: unknown) => {
            alert(
              "confirm",
              row.cli,
              row.version,
              `couldn't download ${name} again to confirm its hash: ${String(error)}`,
              "warning",
            );
            return null;
          });
          if (holds) {
            if (!(await set(row, { confirmedAt: at, state: "fleet", stateAt: at, reason: null, alertedAt: null })))
              continue;
            deps.log?.info("a coding CLI's release goes to every computer", { cli: row.cli, version: row.version });
            out.fleet.push(name);
            changed = true;
            break;
          }
          if (holds === false) {
            // Final: the same address served other bytes, which a person looks at now.
            const held = await set(row, {
              state: "held",
              stateAt: at,
              alertedAt: at,
              reason: "a second download of it didn't match the first",
            });
            if (held) {
              alert(
                "checksum",
                row.cli,
                row.version,
                `${name} is held: a second download of it didn't match the first. It went to no computer.`,
              );
              out.held.push(name);
            }
            continue;
          }
        }
        if (
          !row.alertedAt &&
          now - row.foundAt.getTime() >= UNCONFIRMED_ALERT_MS &&
          (await set(row, { alertedAt: at }))
        ) {
          alert(
            "checksum",
            row.cli,
            row.version,
            `${name} still isn't confirmed by a second download after two days; it went to no computer.`,
          );
        }
        continue;
      }
      if (await set(row, { state: "fleet", stateAt: at, reason: null, alertedAt: null })) {
        deps.log?.info("a coding CLI's release goes to every computer", { cli: row.cli, version: row.version });
        out.fleet.push(name);
        changed = true;
        break;
      }
    }
    // Those not above what every computer has now go to no computer, confirmed or not: they were replaced.
    const floor = floorOf();
    for (const row of rows) {
      if (row.state === "canary" && !isNewerVersion(row.version, floor)) {
        await set(row, { state: "replaced", stateAt: at });
      }
    }
  }
  // The release every computer gets is watched for a while: a rise raises one alert, and a person decides.
  for (const fleet of watchedReleases(all, now)) {
    if (fleet.alertedAt) continue;
    const turns = await releaseTurns(db, fleet.cli, fleet.version, fleet.stateAt, now);
    if (!failureRise(turns)) continue;
    const reason = `${turns.failed} of ${turns.runs} turns with it failed, ${turns.baseFailed} of ${turns.baseRuns} with the versions before it, in the 7 days before`;
    if (!(await set(fleet, { alertedAt: at, reason }))) continue;
    alert(
      "turn",
      fleet.cli,
      fleet.version,
      `${fleet.cli} ${fleet.version} went to every computer and fails more often since: ${reason}. Computers keep it; holding it stops it reaching more.`,
    );
  }

  if (changed) await deps.pubsub.publish(MACHINE_CONTROL_TOPIC, { type: CLI_RELEASES_EVENT }).catch(() => undefined);
  return out;
}

/**
 * A person's hold or promotion of one release, as the job's own: `held` sends it to no computer that doesn't have it
 * (one that has it keeps it: its runner never takes an older pin), `fleet` to every computer at once, watched for a
 * rise as the job's own promotions are. A release whose hash never held can't go to every computer.
 */
export async function setCliReleaseState(
  deps: { db: Database; pubsub: PubSub; now?: () => number },
  cli: string,
  version: string,
  state: "held" | "fleet",
): Promise<CliReleaseRow> {
  const where = and(eq(schema.cliReleases.cli, cli), eq(schema.cliReleases.version, version));
  const [row] = await deps.db.select().from(schema.cliReleases).where(where);
  if (!row) throw new NotFoundError(`No release ${version} of ${cli}`);
  if (row.state === state) return row;
  if (state === "fleet" && !row.confirmedAt) {
    throw new ConflictError(`${cli} ${version}'s hash isn't confirmed`, "unconfirmed");
  }
  const at = new Date(deps.now?.() ?? Date.now());
  const [updated] = await deps.db
    .update(schema.cliReleases)
    .set({ state, stateAt: at, reason: state === "held" ? "held by an operator" : null, alertedAt: null })
    .where(where)
    .returning();
  await deps.pubsub.publish(MACHINE_CONTROL_TOPIC, { type: CLI_RELEASES_EVENT }).catch(() => undefined);
  return updated ?? row;
}
