import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const dir = mkdtempSync(join(tmpdir(), "agentes-deploy-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** An executable stand-in on a PATH of its own. */
function stub(bin: string, name: string, script: string) {
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, name), script);
  chmodSync(join(bin, name), 0o755);
}

// deploy.sh itself, run against git repositories of its own and a stand-in for docker that records every call.
describe("deploy/deploy.sh", () => {
  const origin = join(dir, "origin.git");
  const bin = join(dir, "bin");
  const identity = {
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  const commits = { first: "", second: "", third: "", fourth: "" };
  let runs = 0;

  function git(cwd: string, ...args: string[]): string {
    const run = Bun.spawnSync(["git", ...args], { cwd, env: { ...process.env, ...identity } });
    if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
    return run.stdout.toString().trim();
  }

  function commit(work: string, notes: string): string {
    writeFileSync(join(work, "notes"), notes);
    git(work, "add", "-A");
    git(work, "commit", "--quiet", "-m", notes);
    return git(work, "rev-parse", "HEAD");
  }

  beforeAll(() => {
    git(dir, "init", "--quiet", "--bare", "--initial-branch=main", origin);
    const work = join(dir, "work");
    git(dir, "clone", "--quiet", origin, work);
    mkdirSync(join(work, "deploy/speech"), { recursive: true });
    copyFileSync(join(root, "deploy/deploy.sh"), join(work, "deploy/deploy.sh"));
    writeFileSync(join(work, "deploy/speech/Dockerfile"), "FROM scratch\n");
    writeFileSync(join(work, ".gitignore"), ".env\n");
    const journal = join(work, "packages/db/migrations/meta/_journal.json");
    mkdirSync(join(journal, ".."), { recursive: true });
    const entries = (...whens: number[]) =>
      JSON.stringify({ entries: whens.map((when, idx) => ({ idx, when, tag: `000${idx}_x` })) }, null, 2);
    writeFileSync(journal, entries(1000));
    commits.first = commit(work, "first");
    // The second version brings a migration.
    writeFileSync(journal, entries(1000, 2000));
    commits.second = commit(work, "second");
    // A later version whose compose file has a service the versions before it don't have.
    writeFileSync(join(work, "services"), "postgres\nagentes\nnewcomer\nspeech\n");
    commits.third = commit(work, "third");
    // A later version that changes the compose file.
    writeFileSync(join(work, "docker-compose.yml"), "services: {}\n");
    commits.fourth = commit(work, "fourth");
    git(work, "push", "--quiet", "origin", "HEAD:main");

    // `compose config` answers as for an .env with AGENTES_IMAGE=agentes:current and no backup profile, or with the
    // services in the checkout's `services`, else the state's. Files in the state make the speech image's build, the
    // speech service's start or the app's health check fail. An image id's line in the state's `platforms` names its
    // manifest for the daemon's platform (else the id itself), as with the containerd image store; `no-platform` is a
    // Docker whose image inspect lacks --platform.
    stub(
      bin,
      "docker",
      `#!/usr/bin/env bash
set -euo pipefail
state=$STUB_STATE
printf '%s\\n' "\${AGENTES_IMAGE:+AGENTES_IMAGE=$AGENTES_IMAGE }docker $*" >>"$state/calls"
id_of() { awk -v tag="$1" '$1 == tag { id = $2 } END { if (id == "") exit 1; print id }' "$state/tags"; }
tag() { { grep -v "^$1 " "$state/tags" || true; echo "$1 $2"; } >"$state/tags.new" && mv "$state/tags.new" "$state/tags"; }
platform_of() { { cat "$state/platforms" 2>/dev/null || true; } | awk -v id="$1" '$1 == id { m = $2 } END { print (m == "" ? id : m) }'; }
case "$*" in
"compose config --images") printf 'pgvector/pgvector:0.8.7-pg18\\nagentes:current\\n' ;;
"compose config --services") cat services 2>/dev/null || cat "$state/services" 2>/dev/null || printf 'postgres\\nagentes\\n' ;;
"version --format "*) echo linux/amd64 ;;
"image inspect --platform linux/amd64 --format {{.Id}} "*) [[ ! -f $state/no-platform ]] && platform_of "$(id_of "$7")" ;;
"image inspect --format {{index"*) cat "$state/speech-label" 2>/dev/null ;;
"image inspect --format "*) id_of "$5" ;;
"build "*" -") cat >"$state/dockerfile" && tag agentes:next sha256:versioned ;;
"compose ps --quiet backup") [[ ! -f $state/backup-image ]] || echo c0ffee ;;
"compose ps --quiet postgres") [[ ! -f $state/postgres-hash ]] || echo cafe ;;
"inspect --format {{index .Config.Labels "*" cafe") echo p1 ;;
"compose config --hash postgres") echo "postgres $(cat "$state/postgres-hash")" ;;
'inspect --format {{index .Config.Labels "com.docker.compose.image"}} c0ffee') cat "$state/backup-image" ;;
"inspect --format {{index .Config.Labels "*" c0ffee") echo h1 ;;
"compose config --hash backup") echo "backup $(cat "$state/backup-hash" 2>/dev/null || echo h1)" ;;
"build --quiet --tag agentes-backup:current deploy/backup") tag agentes-backup:current "$(cat "$state/backup-build" 2>/dev/null || echo sha256:backup)" ;;
"build "*" deploy/speech") [[ ! -f $state/speech-fails ]] && echo "\${4#*=}" >"$state/speech-label" ;;
"compose up --detach speech") [[ ! -f $state/speech-down ]] ;;
"compose up --detach --wait "*) [[ ! -f $state/unhealthy ]] ;;
"build "*) tag agentes:next sha256:new ;;
"tag "*) tag "$3" "$(id_of "$2" || echo "$2")" ;;
"compose exec -T postgres psql "*__drizzle_migrations*) cat "$state/applied" 2>/dev/null ;;
"compose exec -T postgres psql "*pg_create_restore_point*) ;;
"compose exec -T postgres psql "*)
  left=$(cat "$state/dumping")
  if ((left > 0)); then echo $((left - 1)) >"$state/dumping" && echo 1; fi ;;
esac
`,
    );
    stub(bin, "sleep", `#!/bin/sh\necho "sleep $*" >>"$STUB_STATE/calls"\n`);
  });

  /**
   * A server's checkout at `at` with this .env, where `agentes:current` is the image `sha256:old`, and the next
   * `dumping` looks at the database find a dump running. Its database has recorded no migration unless the state's
   * `applied` file says the newest one's `when`.
   */
  function server(at: string, env: string, dumping = 0) {
    runs += 1;
    const path = join(dir, `server-${runs}`);
    const state = join(dir, `state-${runs}`);
    git(dir, "clone", "--quiet", origin, path);
    git(path, "checkout", "--quiet", "--detach", at);
    writeFileSync(join(path, ".env"), env);
    mkdirSync(state);
    writeFileSync(join(state, "tags"), "agentes:current sha256:old\n");
    writeFileSync(join(state, "calls"), "");
    writeFileSync(join(state, "dumping"), String(dumping));
    return {
      state,
      head: () => git(path, "rev-parse", "HEAD"),
      deploy(args: string[], env: Record<string, string> = {}) {
        const run = Bun.spawnSync(["bash", join(path, "deploy/deploy.sh"), ...args], {
          cwd: dir,
          env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, STUB_STATE: state, ...identity, ...env },
        });
        const calls = readFileSync(join(state, "calls"), "utf8").split("\n").filter(Boolean);
        return { code: run.exitCode, out: `${run.stdout}${run.stderr}`, calls };
      },
    };
  }

  const cloud = [
    "AGENTES_IMAGE=agentes:current",
    "RUN_MIGRATIONS_ON_BOOT=false",
    "MACHINE_PROVISIONING=external",
    "S3_ENDPOINT=https://account.r2.cloudflarestorage.com",
    'S3_BUCKET="agentes-files"',
    "S3_ACCESS_KEY_ID=key",
    "S3_SECRET_ACCESS_KEY=secret",
  ];

  test("a Cloud server with its files' bucket: built, migrated before the switch, up with a wait past the image's start period", () => {
    const at = server(commits.first, `${cloud.join("\n")}\n`);
    const { code, out, calls } = at.deploy([commits.second]);
    expect({ code, out }).toMatchObject({ code: 0 });
    expect(at.head()).toBe(commits.second);
    const steps = [
      "docker build --tag agentes:next .",
      "AGENTES_IMAGE=agentes:next docker compose run --rm agentes migrate",
      "docker tag agentes:next agentes:current",
      "docker compose up --detach --wait --wait-timeout ",
    ].map((step) => calls.findIndex((call) => call.startsWith(step)));
    expect(steps.filter((index) => index < 0)).toEqual([]);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    // A version that boots slowly but well is not rolled back: the wait outlasts the health check's start period.
    const wait = Number(/--wait-timeout (\d+)/.exec(calls[steps[3] ?? -1] ?? "")?.[1]);
    const startPeriod = Number(/--start-period=(\d+)s/.exec(readFileSync(join(root, "Dockerfile"), "utf8"))?.[1]);
    expect(startPeriod).toBeGreaterThan(0);
    expect(wait).toBeGreaterThan(startPeriod);
  });

  test("a Cloud server without its files' bucket stops before anything is built: files would live on its disk alone", () => {
    for (const lacking of ["S3_BUCKET", "S3_SECRET_ACCESS_KEY"]) {
      const env = cloud.map((line) => (line.replace(/"/g, "").startsWith(`${lacking}=`) ? `${lacking}=` : line));
      const at = server(commits.first, `${env.join("\n")}\n`);
      const { code, out, calls } = at.deploy([commits.second]);
      expect(code).toBe(1);
      expect(out).toContain(`MACHINE_PROVISIONING=external, so files go to the S3_* bucket, and it lacks ${lacking}`);
      expect(out).toContain("Files already on this server's disk are not moved");
      expect(at.head()).toBe(commits.first);
      expect(calls.filter((call) => call.startsWith("docker build") || call.includes(" migrate"))).toEqual([]);
    }
    // A test server that keeps its files on its disk on purpose says so, and deploys without a bucket.
    const test = cloud.filter((line) => !line.startsWith("S3_")).concat("FILES_ON_DISK=accepted");
    expect(server(commits.first, `${test.join("\n")}\n`).deploy([commits.second]).code).toBe(0);
    // A self-hosted server keeps its files where it likes (FILES_DIR or Postgres).
    const selfHosted = server(commits.first, "AGENTES_IMAGE=agentes:current\nRUN_MIGRATIONS_ON_BOOT=false\n");
    expect(selfHosted.deploy([commits.second]).code).toBe(0);
  });

  test("a version as the second argument goes into the image as APP_VERSION, through the commit's own script", () => {
    const env = "AGENTES_IMAGE=agentes:current\nRUN_MIGRATIONS_ON_BOOT=false\n";
    const at = server(commits.first, env);
    const { code, out, calls } = at.deploy([commits.second, "2026.10.31.4"]);
    expect({ code, out }).toMatchObject({ code: 0 });
    expect(out).toContain("(2026.10.31.4) is live");
    const steps = [
      "docker build --tag agentes:next .",
      "docker build --quiet --tag agentes:next -",
      // A restore point named after the version, for continuous backups, right before the migration.
      "docker compose exec -T postgres psql -U agentes -d agentes -tAc select pg_create_restore_point('deploy-2026.10.31.4')",
      "AGENTES_IMAGE=agentes:next docker compose run --rm agentes migrate",
    ].map((step) => calls.findIndex((call) => call.startsWith(step)));
    expect(steps.filter((index) => index < 0)).toEqual([]);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(readFileSync(join(at.state, "dockerfile"), "utf8")).toBe(
      "FROM agentes:next\nENV APP_VERSION=2026.10.31.4\n",
    );

    // Without one, the image is the commit's build alone, as before.
    const plain = server(commits.first, env).deploy([commits.second]);
    expect(plain.code).toBe(0);
    expect(plain.calls.filter((call) => call.endsWith(" -"))).toEqual([]);

    const bad = server(commits.first, env);
    const refused = bad.deploy([commits.second, "1.0; rm -rf /"]);
    expect(refused.code).toBe(2);
    expect(refused.out).toContain("not a version");
    expect(refused.calls).toEqual([]);
  });

  test("the speech service never holds the app: built only when deploy/speech changed, started once the app is live, its failures only said", () => {
    const env =
      "AGENTES_IMAGE=agentes:current\nRUN_MIGRATIONS_ON_BOOT=false\nAGENTES_SPEECH_IMAGE=agentes-speech:current\n";
    const withSpeech = (...trouble: string[]) => {
      const at = server(commits.first, env);
      writeFileSync(join(at.state, "services"), "postgres\nagentes\nspeech\n");
      for (const file of trouble) writeFileSync(join(at.state, file), "");
      return at;
    };
    const index = (calls: string[], start: string) => calls.findIndex((call) => call.startsWith(start));

    const at = withSpeech();
    const first = at.deploy([commits.second]);
    expect({ code: first.code, out: first.out }).toMatchObject({ code: 0 });
    const tree = git(join(dir, `server-${runs}`), "rev-parse", "HEAD:deploy/speech");
    const build = `docker build --quiet --label agentes.speech=${tree} --tag agentes-speech:current deploy/speech`;
    // The app's wait names its services, never speech, and the speech image builds only after the app is live.
    expect(first.calls).toContain("docker compose up --detach --wait --wait-timeout 150 postgres agentes");
    expect(index(first.calls, build)).toBeGreaterThan(index(first.calls, "docker compose up --detach --wait"));
    expect(index(first.calls, "docker compose up --detach speech")).toBeGreaterThan(index(first.calls, build));
    expect(first.out).toContain("building the speech image");
    // The next deploy of the same folder finds its label and builds nothing.
    const again = at.deploy([commits.second]);
    expect(again.calls.filter((call) => call.endsWith(" deploy/speech"))).toHaveLength(1);

    for (const [trouble, said] of [
      ["speech-fails", "the speech image didn't build"],
      ["speech-down", "the speech service didn't start"],
    ]) {
      const run = withSpeech(trouble).deploy([commits.second]);
      expect({ code: run.code }).toEqual({ code: 0 });
      expect(run.out).toContain(said);
      expect(run.out).toContain("is live");
    }

    // An app that doesn't get healthy goes back without speech, which is neither built nor started.
    const failed = withSpeech("unhealthy").deploy([commits.second]);
    expect(failed.code).toBe(1);
    expect(failed.calls.filter((call) => call.startsWith("docker compose up --detach --wait"))).toEqual([
      "docker compose up --detach --wait --wait-timeout 150 postgres agentes",
      "docker compose up --detach --wait --wait-timeout 150 postgres agentes",
    ]);
    expect(failed.calls.filter((call) => call.includes("speech"))).toEqual([]);
  });

  test("a rollback brings up the previous version's own services, never ones only the new compose file has", () => {
    const at = server(commits.second, "AGENTES_IMAGE=agentes:current\nRUN_MIGRATIONS_ON_BOOT=false\n");
    writeFileSync(join(at.state, "unhealthy"), "");
    const run = at.deploy([commits.third]);
    expect(run.code).toBe(1);
    expect(at.head()).toBe(commits.second);
    expect(run.calls.filter((call) => call.startsWith("docker compose up --detach --wait"))).toEqual([
      "docker compose up --detach --wait --wait-timeout 150 postgres agentes newcomer",
      "docker compose up --detach --wait --wait-timeout 150 postgres agentes",
    ]);
  });

  test("a dump in progress holds every table: the migration waits for it to end, and one that outlasts the wait stops the deploy", () => {
    const env = "AGENTES_IMAGE=agentes:current\nRUN_MIGRATIONS_ON_BOOT=false\n";
    const looks = (calls: string[]) =>
      calls.flatMap((call) => (call.includes("pg_stat_activity") ? ["look"] : call.startsWith("sleep ") ? [call] : []));

    const at = server(commits.first, env, 2);
    const { code, out, calls } = at.deploy([commits.second]);
    expect({ code, out }).toMatchObject({ code: 0 });
    const migrate = calls.findIndex((call) => call.includes(" migrate"));
    expect(looks(calls.slice(0, migrate))).toEqual(["look", "sleep 10", "look", "sleep 10", "look"]);
    expect(looks(calls.slice(migrate))).toEqual([]);

    const stuck = server(commits.first, env, 1000);
    const run = stuck.deploy([commits.second]);
    expect(run.code).toBe(1);
    expect(run.out).toContain("a dump of the database is still running after 5 minutes");
    expect(run.calls.filter((call) => call.includes(" migrate") || call.startsWith("docker tag"))).toEqual([]);
    expect(stuck.head()).toBe(commits.first);
  });

  test("a version that would recreate the postgres container waits for DEPLOY_RESTART_POSTGRES=1", () => {
    const env = "AGENTES_IMAGE=agentes:current\nRUN_MIGRATIONS_ON_BOOT=false\n";
    const at = server(commits.first, env);
    // The running container's definition (p1) is not the one the new compose file asks for.
    writeFileSync(join(at.state, "postgres-hash"), "p2");
    const refused = at.deploy([commits.second]);
    expect(refused.code).not.toBe(0);
    expect(refused.out).toContain("changes the postgres service, so it would restart the database");
    expect(refused.calls.filter((call) => call.startsWith("docker build") || call.includes(" migrate"))).toEqual([]);
    expect(at.head()).toBe(commits.first);
    const chosen = at.deploy([commits.second], { DEPLOY_RESTART_POSTGRES: "1" });
    expect({ code: chosen.code, out: chosen.out }).toMatchObject({ code: 0 });
    expect(at.head()).toBe(commits.second);
    // The same definition: no restart, nothing to ask.
    writeFileSync(join(at.state, "postgres-hash"), "p1");
    expect(at.deploy([commits.third]).code).toBe(0);
  });

  test("a version with no migration the database lacks goes ahead while a dump runs, unless compose would recreate the backup container", () => {
    const env = "AGENTES_IMAGE=agentes:current\nRUN_MIGRATIONS_ON_BOOT=false\n";
    const looks = (calls: string[]) => calls.filter((call) => call.includes("pg_stat_activity")).length;
    // A server whose backup container runs `sha256:backup`, whose next backup build gives `built`, and a dump that
    // outlasts the wait.
    const dumping = (from: string, applied: number, built = "sha256:backup") => {
      const at = server(from, env, 1000);
      writeFileSync(join(at.state, "applied"), String(applied));
      writeFileSync(join(at.state, "services"), "postgres\nagentes\nbackup\n");
      writeFileSync(join(at.state, "tags"), "agentes:current sha256:old\nagentes-backup:current sha256:backup\n");
      writeFileSync(join(at.state, "backup-image"), "sha256:backup");
      writeFileSync(join(at.state, "backup-build"), built);
      return at;
    };
    const stopped = (run: { code: number | null; out: string }) => {
      expect(run.code).toBe(1);
      expect(run.out).toContain("a dump of the database is still running after 5 minutes");
    };

    // The database has the second version's migration already, and the backup container is the service's.
    const nothingNew = dumping(commits.first, 2000).deploy([commits.second]);
    expect({ code: nothingNew.code, out: nothingNew.out }).toMatchObject({ code: 0 });
    expect(looks(nothingNew.calls)).toBe(0);
    expect(nothingNew.calls).toContain("AGENTES_IMAGE=agentes:next docker compose run --rm agentes migrate");

    // It lacks it: the migration waits for the dump.
    const migration = dumping(commits.first, 1000).deploy([commits.second]);
    stopped(migration);
    expect(looks(migration.calls)).toBeGreaterThan(1);

    // The backup image rebuilt from cache with the containerd image store: a new index (its provenance has the build
    // time), the same manifest for the platform, so compose keeps the container.
    const rebuilt = dumping(commits.first, 2000, "sha256:rebuilt");
    writeFileSync(join(rebuilt.state, "platforms"), "sha256:rebuilt sha256:backup\n");
    const kept = rebuilt.deploy([commits.second]);
    expect({ code: kept.code, out: kept.out }).toMatchObject({ code: 0 });
    expect(looks(kept.calls)).toBe(0);
    // A Docker that can't say the platform's manifest waits, as for a new image.
    const unsure = dumping(commits.first, 2000);
    writeFileSync(join(unsure.state, "no-platform"), "");
    stopped(unsure.deploy([commits.second]));

    // A new backup image: compose would recreate the container that runs the dump. A deploy again, once the first
    // stopped, finds the tag on the new image already, and the container still on the old one.
    const fresh = dumping(commits.first, 2000, "sha256:fresh");
    stopped(fresh.deploy([commits.second]));
    writeFileSync(join(fresh.state, "dumping"), "1000");
    stopped(fresh.deploy([commits.second]));
    // Its settings changed, or the compose file did.
    const settings = dumping(commits.first, 2000);
    writeFileSync(join(settings.state, "backup-hash"), "h2");
    stopped(settings.deploy([commits.second]));
    stopped(dumping(commits.third, 2000).deploy([commits.fourth]));
  }, 30_000);
});

// The backup service's schedule, with stand-ins for the clock, the bucket and the wait: the stand-in for `sleep`
// writes down how long the service would wait for its next dump, then stops it.
describe("deploy/backup/backup.sh", () => {
  const bin = join(dir, "backup-bin");
  // Thursday 2026-10-29, 10:20 UTC.
  const now = Date.UTC(2026, 9, 29, 10, 20) / 1000;

  beforeAll(() => {
    copyFileSync(join(root, "deploy/backup/backup.sh"), join(dir, "backup.sh"));
    chmodSync(join(dir, "backup.sh"), 0o755);
    // A dump from a moment ago is in the bucket, so the service goes straight to its schedule.
    stub(
      bin,
      "rclone",
      `#!/bin/sh\necho "$*" >>"$STUB_STATE/rclone"\ncase "$*" in *lsf*) echo agentes-20261029-100000.dump ;; esac\n`,
    );
    stub(bin, "date", `#!/bin/sh\ncase "$*" in *+%s*) echo "${now}" ;; *) exec /bin/date "$@" ;; esac\n`);
    stub(bin, "sleep", `#!/bin/sh\necho "$1" >"$STUB_STATE/sleep"\nkill -TERM "$PPID"\n`);
  });

  function schedule(hours?: string, at?: string) {
    const state = mkdtempSync(join(dir, "backup-"));
    const run = Bun.spawnSync(["sh", join(dir, "backup.sh")], {
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        STUB_STATE: state,
        S3_BACKUP_BUCKET: "backups",
        ...(hours === undefined ? {} : { BACKUP_INTERVAL_HOURS: hours }),
        ...(at === undefined ? {} : { BACKUP_HOURS: at }),
      },
      timeout: 10_000,
    });
    return {
      err: run.stderr.toString(),
      maxAge: /--max-age (\S+)/.exec(readFileSync(join(state, "rclone"), "utf8"))?.[1],
      sleep: Number(readFileSync(join(state, "sleep"), "utf8")),
    };
  }

  test("a dump a day at 03:00 UTC by default; BACKUP_INTERVAL_HOURS dumps every that many hours from then", () => {
    // Until tomorrow 03:00; a dump younger than 26 hours at start counts.
    expect(schedule()).toMatchObject({ maxAge: "26h", sleep: 16 * 3600 + 40 * 60 });
    // Until 11:00.
    expect(schedule("1")).toMatchObject({ maxAge: "3h", sleep: 40 * 60 });
    // 03:00, 09:00, 15:00, 21:00: until 15:00.
    expect(schedule("6")).toMatchObject({ maxAge: "8h", sleep: 4 * 3600 + 40 * 60 });
  });

  test("an interval that isn't a whole number of hours says so and keeps a dump a day", () => {
    for (const hours of ["abc", "0", "1.5"]) {
      const run = schedule(hours);
      expect(run.err).toContain(`BACKUP_INTERVAL_HOURS=${hours} is not a whole number of hours`);
      expect(run).toMatchObject({ maxAge: "26h", sleep: 16 * 3600 + 40 * 60 });
    }
  });

  test("BACKUP_HOURS dumps at each of its UTC hours, in place of the interval", () => {
    // Tomorrow 02:00; the longest gap, 8:00 to 2:00, plus 2 hours.
    expect(schedule("6", "02,08")).toMatchObject({ maxAge: "20h", sleep: 15 * 3600 + 40 * 60 });
    expect(schedule(undefined, " 8, 2,2 ")).toMatchObject({ maxAge: "20h", sleep: 15 * 3600 + 40 * 60 });
    // Later today.
    expect(schedule(undefined, "23,11")).toMatchObject({ maxAge: "14h", sleep: 40 * 60 });
    expect(schedule(undefined, "0,6,12,18")).toMatchObject({ maxAge: "8h", sleep: 1 * 3600 + 40 * 60 });
    // One hour: a dump a day.
    expect(schedule(undefined, "06")).toMatchObject({ maxAge: "26h", sleep: 19 * 3600 + 40 * 60 });
    expect(schedule(undefined, "\t2")).toMatchObject({ err: "", maxAge: "26h", sleep: 15 * 3600 + 40 * 60 });
    // Empty, as compose passes it unset: the interval's schedule, without a word.
    expect(schedule("6", "")).toMatchObject({ err: "", maxAge: "8h", sleep: 4 * 3600 + 40 * 60 });
  });

  test("a BACKUP_HOURS that isn't a list of hours says so and keeps the interval's schedule", () => {
    for (const at of ["24", "2,x", "0,x", "2,2.0", "11,11x", "0,-0", "8.5", "-1", "002"]) {
      const run = schedule("6", at);
      expect(run.err).toContain(`BACKUP_HOURS=${at} is not a list of UTC hours`);
      expect(run).toMatchObject({ maxAge: "8h", sleep: 4 * 3600 + 40 * 60 });
    }
  });

  // One dump right away, with stand-ins for pg_dump, age and the bucket: what went up, and under which name.
  function once(env: Record<string, string> = {}) {
    const state = mkdtempSync(join(dir, "once-"));
    const own = join(dir, "once-bin");
    stub(
      own,
      "pg_dump",
      `#!/bin/sh\nfor a in "$@"; do case "$a" in --file=*) echo plain >"\${a#--file=}" ;; esac; done\n`,
    );
    stub(own, "age", `#!/bin/sh\nprintf '%s' "$*" >"$STUB_STATE/age"\n{ echo encrypted; cat; }\n`);
    stub(
      own,
      "rclone",
      `#!/bin/sh\nprintf '%s\\n' "$*" >>"$STUB_STATE/rclone"\ncase "$1" in copyto) shift $(($# - 2)); cat "$1" >"$STUB_STATE/uploaded" ;; esac\n`,
    );
    const run = Bun.spawnSync(["sh", join(dir, "backup.sh"), "now"], {
      env: {
        PATH: `${own}:${process.env.PATH}`,
        STUB_STATE: state,
        DATABASE_URL: "postgres://test",
        S3_BACKUP_BUCKET: "backups",
        ...env,
      },
      timeout: 10_000,
    });
    const read = (name: string) => (existsSync(join(state, name)) ? readFileSync(join(state, name), "utf8") : "");
    const calls = read("rclone").split("\n").filter(Boolean);
    return {
      code: run.exitCode,
      out: run.stdout.toString(),
      age: read("age"),
      uploaded: read("uploaded"),
      copyto: calls.find((call) => call.startsWith("copyto")),
      // The retention, which covers both names so a bucket that switches encryption keeps its cleanup.
      retention: calls.find((call) => call.startsWith("delete")),
    };
  }

  test("BACKUP_AGE_RECIPIENT encrypts the dump to that public key and uploads it as .dump.age", () => {
    const run = once({ BACKUP_AGE_RECIPIENT: "age1test" });
    expect({ code: run.code, age: run.age, uploaded: run.uploaded }).toEqual({
      code: 0,
      age: "--encrypt --recipient age1test",
      uploaded: "encrypted\nplain\n",
    });
    expect(run.copyto).toMatch(
      /^copyto --s3-chunk-size 32M \/tmp\/agentes\.dump\.age :s3:backups\/agentes-\d{8}-\d{6}\.dump\.age$/,
    );
    expect(run.out).toMatch(/agentes-\d{8}-\d{6}\.dump\.age uploaded/);
    expect(run.retention).toContain("--include agentes-*.dump.age");
  });

  test("without BACKUP_AGE_RECIPIENT the dump goes up as pg_dump wrote it", () => {
    const run = once();
    expect({ code: run.code, age: run.age, uploaded: run.uploaded }).toEqual({
      code: 0,
      age: "",
      uploaded: "plain\n",
    });
    expect(run.copyto).toMatch(
      /^copyto --s3-chunk-size 32M \/tmp\/agentes\.dump :s3:backups\/agentes-\d{8}-\d{6}\.dump$/,
    );
    expect(run.out).toMatch(/agentes-\d{8}-\d{6}\.dump uploaded/);
    expect(run.retention).toContain("--include agentes-*.dump ");
  });

  test("the dump goes up in 32 MiB parts unless BACKUP_PART_SIZE sets another size", () => {
    expect(once().copyto).toStartWith("copyto --s3-chunk-size 32M /tmp/agentes.dump ");
    const run = once({ BACKUP_PART_SIZE: "64M" });
    expect({ code: run.code, uploaded: run.uploaded }).toEqual({ code: 0, uploaded: "plain\n" });
    expect(run.copyto).toStartWith("copyto --s3-chunk-size 64M /tmp/agentes.dump ");
  });
});

// Continuous backups (BACKUP_MODE=pitr), with stand-ins for WAL-G, Postgres's programs, the clock and the waits.
describe("deploy/backup/backup.sh in pitr mode", () => {
  // Thursday 2026-10-29, 10:20 UTC, as in the schedule's tests.
  const now = Date.UTC(2026, 9, 29, 10, 20) / 1000;
  // An armored key on one line, with literal \n, the way an .env line holds it.
  const publicKey = "-----BEGIN PGP PUBLIC KEY BLOCK-----\\n\\nmQENBGc=\\n-----END PGP PUBLIC KEY BLOCK-----";
  const privateKey = "-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nlQOYBGc=\n-----END PGP PRIVATE KEY BLOCK-----\n";
  const shared = join(dir, "pitr-bin");

  beforeAll(() => {
    copyFileSync(join(root, "deploy/backup/backup.sh"), join(dir, "backup.sh"));
    chmodSync(join(dir, "backup.sh"), 0o755);
    // Two bases in the bucket: this morning's (finished 07:14) and yesterday's (finished 07:15).
    stub(
      shared,
      "wal-g",
      `#!/bin/sh
printf '%s\\n' "$*" >>"$STUB_STATE/walg"
case $1 in
wal-push)
  case $2 in *03) echo "upload: 503 Service Unavailable" >&2 && exit 1 ;; esac
  printf '%s %s %s\\n' "$PGDATA" "$WALG_UPLOAD_CONCURRENCY" "$(basename "$2")" >>"$STUB_STATE/pushed" ;;
backup-push)
  env | grep -E '^(WALG_|AWS_|PG(HOST|PORT|USER|PASSWORD|DATABASE)=)' | sort >"$STUB_STATE/backup-env"
  cp "$WALG_PGP_KEY_PATH" "$STUB_STATE/key" 2>/dev/null || true ;;
backup-fetch)
  touch "$2/PG_VERSION"
  cp "$WALG_PGP_KEY_PATH" "$STUB_STATE/key" 2>/dev/null || true ;;
backup-list)
  echo '[{"backup_name":"base_000000010000000000000009","time":"2026-10-29T07:14:00.5Z","finish_time":"2026-10-29T07:14:00.5Z"},{"backup_name":"base_000000010000000000000004","time":"2026-10-28T07:15:00Z","finish_time":"2026-10-28T07:15:00Z"}]' ;;
esac
`,
    );
    stub(shared, "psql", `#!/bin/sh\necho "\${STUB_ARCHIVE:-on}"\n`);
    // Up when a test says so, or once the replay below has promoted (its pid written, recovery.signal gone).
    stub(
      shared,
      "pg_isready",
      `#!/bin/sh\n[ -e "$STUB_STATE/postgres.pid" ] && [ ! -e "$PGDATA/recovery.signal" ] && exit 0\nexit "\${STUB_PG_UP:-2}"\n`,
    );
    stub(
      shared,
      "pg_controldata",
      `#!/bin/sh\necho "Database cluster state:               \${STUB_CLUSTER_STATE:-shut down}"\n`,
    );
    stub(shared, "date", `#!/bin/sh\ncase "$*" in *+%s*) echo "${now}" ;; *) exec /bin/date "$@" ;; esac\n`);
    // The replay: says where it would replay to, then promotes (recovery.signal goes) and runs until pg_ctl stops it.
    stub(
      shared,
      "postgres",
      `#!/bin/sh\nprintf '%s\\n' "$@" >"$STUB_STATE/postgres"\necho $$ >"$STUB_STATE/postgres.pid"\nrm "$PGDATA/recovery.signal"\nexec /bin/sleep 30\n`,
    );
    stub(shared, "pg_ctl", `#!/bin/sh\necho "$*" >"$STUB_STATE/pg_ctl"\nkill "$(cat "$STUB_STATE/postgres.pid")"\n`);
    // The short waits pass at once; the schedule's wait is written down and ends the run once the pusher is done.
    stub(
      shared,
      "sleep",
      `#!/bin/sh
case $1 in 2 | 5 | 30) exec /bin/sleep 0.1 ;; esac
echo "$1" >"$STUB_STATE/sleep"
for _ in $(seq 100); do
  if [ ! -e "$STUB_STATE/spool/000000010000000000000001" ] && [ ! -e "$STUB_STATE/spool/000000010000000000000002" ] &&
    grep -q 503 "$STUB_STATE/spool/backup-status.json" 2>/dev/null; then break; fi
  /bin/sleep 0.1
done
kill -TERM "$PPID"
`,
    );
  });

  /** A run of backup.sh with a spool holding `spooled`, and a data directory holding `data`. */
  function pitr(
    args: string[],
    options: { env?: Record<string, string>; stdin?: string; spooled?: string[]; data?: string[] } = {},
  ) {
    const state = mkdtempSync(join(dir, "pitr-"));
    const spool = join(state, "spool");
    const pgdata = join(state, "pg/18/docker");
    mkdirSync(spool);
    mkdirSync(pgdata, { recursive: true });
    for (const name of options.spooled ?? []) writeFileSync(join(spool, name), name);
    for (const name of options.data ?? []) writeFileSync(join(pgdata, name), name);
    const run = Bun.spawnSync(["sh", join(dir, "backup.sh"), ...args], {
      env: {
        PATH: `${shared}:${process.env.PATH}`,
        STUB_STATE: state,
        DATABASE_URL: "postgres://agentes:s3cret@postgres:5432/agentes",
        S3_BACKUP_BUCKET: "backups/core",
        S3_ENDPOINT: "http://s3:8080",
        BACKUP_MODE: "pitr",
        BACKUP_WAL_SPOOL: spool,
        PGDATA: pgdata,
        ...options.env,
      },
      stdin: options.stdin === undefined ? "ignore" : Buffer.from(options.stdin),
      timeout: 20_000,
    });
    const read = (name: string) => (existsSync(join(state, name)) ? readFileSync(join(state, name), "utf8") : "");
    const lines = (name: string) => read(name).split("\n").filter(Boolean);
    return { state, spool, pgdata, code: run.exitCode, out: `${run.stdout}${run.stderr}`, read, lines };
  }

  test("the service pushes each whole spooled file and deletes it once pushed; a failed push stays for the next try", () => {
    const temporary = "archtemp.000000010000000000000004.77.1761733200";
    const run = pitr([], {
      env: { BACKUP_BASE_HOUR: "07" },
      spooled: [
        "000000010000000000000001",
        "000000010000000000000002",
        "000000010000000000000003",
        "00000002.history",
        temporary,
      ],
    });
    expect(run.code).toBe(0);
    expect(run.out).toContain("continuous backups to s3://backups/core/pitr");
    expect(run.out).toContain("pushing 000000010000000000000003 failed, it stays in the spool");
    // Postgres's temporary file is half a segment: never pushed, never deleted.
    expect(readdirSync(run.spool).sort()).toEqual(["000000010000000000000003", temporary, "backup-status.json"]);
    // Away from the read-only data directory, one file per WAL-G.
    expect(run.lines("pushed").sort()).toEqual([
      "/tmp 1 000000010000000000000001",
      "/tmp 1 000000010000000000000002",
      "/tmp 1 00000002.history",
    ]);
    const status = JSON.parse(run.read("spool/backup-status.json"));
    expect(status).toMatchObject({
      mode: "pitr",
      last_base_backup: "base_000000010000000000000009",
      last_base_backup_at: "2026-10-29T07:14:00.5Z",
      spool_files: 1,
    });
    expect(status.last_wal_pushed).toMatch(/^(000000010000000000000001|000000010000000000000002|00000002\.history)$/);
    expect(status.last_wal_error).toContain("503");
    // This morning's base is recent: none at start, and the next at 07:00 UTC tomorrow.
    expect(run.lines("walg").filter((call) => call.startsWith("backup-push"))).toEqual([]);
    expect(Number(run.read("sleep"))).toBe(20 * 3600 + 40 * 60);
  });

  test("a base backup: rate-limited, encrypted to the public key, then the retention keeps the window's bases", () => {
    const run = pitr(["base"], { env: { BACKUP_RETENTION_DAYS: "3", BACKUP_PGP_PUBLIC_KEY: publicKey } });
    expect(run.code).toBe(0);
    expect(run.lines("walg").filter((call) => !call.startsWith("backup-list"))).toEqual([
      `backup-push ${run.pgdata}`,
      "delete retain FULL 4 --confirm",
      "delete garbage --confirm",
    ]);
    expect(run.lines("backup-env")).toEqual(
      expect.arrayContaining([
        "AWS_ENDPOINT=http://s3:8080",
        "AWS_REQUEST_CHECKSUM_CALCULATION=WHEN_REQUIRED",
        "AWS_RESPONSE_CHECKSUM_VALIDATION=WHEN_REQUIRED",
        "AWS_S3_FORCE_PATH_STYLE=true",
        "PGDATABASE=agentes",
        "PGHOST=postgres",
        "PGPASSWORD=s3cret",
        "PGPORT=5432",
        "PGUSER=agentes",
        "WALG_COMPRESSION_METHOD=zstd",
        "WALG_DISK_RATE_LIMIT=125829120",
        "WALG_S3_PREFIX=s3://backups/core/pitr",
      ]),
    );
    expect(run.read("key")).toBe(`${publicKey.replaceAll("\\n", "\n")}\n`);
    expect(JSON.parse(run.read("spool/backup-status.json")).last_base_backup).toBe("base_000000010000000000000009");
    // 0 lifts the limit.
    const unlimited = pitr(["base"], { env: { BACKUP_DISK_RATE_LIMIT: "0" } });
    expect(unlimited.code).toBe(0);
    expect(unlimited.read("backup-env")).not.toContain("WALG_DISK_RATE_LIMIT");
    expect(unlimited.lines("walg")).toContain("delete retain FULL 8 --confirm");
  });

  test("a base backup while another runs leaves it alone: its retention would delete the other's files", () => {
    const spool = mkdtempSync(join(dir, "pitr-locked-"));
    const holder = Bun.spawn(["flock", join(spool, ".base.lock"), "sleep", "20"]);
    try {
      while (Bun.spawnSync(["flock", "-n", join(spool, ".base.lock"), "true"]).exitCode === 0) Bun.sleepSync(20);
      const run = pitr(["base"], { env: { BACKUP_WAL_SPOOL: spool } });
      expect(run.code).toBe(0);
      expect(run.out).toContain("another base backup is running");
      expect(run.read("walg")).toBe("");
    } finally {
      holder.kill();
    }
  });

  test("pitr with archiving off refuses and names the setting to change", () => {
    const run = pitr(["base"], { env: { STUB_ARCHIVE: "off" } });
    expect(run.code).toBe(1);
    expect(run.out).toContain("set POSTGRES_ARCHIVE_MODE=on in .env");
    expect(run.read("walg")).toBe("");
  });

  test("a restore to a moment: the newest base that finished before it, the old files moved aside, a replay to it", () => {
    const run = pitr(["restore", "--time", "2026-10-29T09:00:00Z"], {
      env: { BACKUP_PGP_PUBLIC_KEY: publicKey },
      stdin: privateKey,
      data: ["PG_VERSION", "postmaster.pid"],
    });
    expect({ code: run.code, out: run.out }).toMatchObject({ code: 0 });
    expect(run.lines("walg")).toContain(`backup-fetch ${run.pgdata} base_000000010000000000000009`);
    expect(run.read("key")).toBe(privateKey);
    const aside = readdirSync(join(run.state, "pg")).filter((name) => name.startsWith("before-restore-"));
    expect(aside).toHaveLength(1);
    expect(readdirSync(join(run.state, "pg", aside[0] ?? "")).sort()).toEqual(["PG_VERSION", "postmaster.pid"]);
    expect(run.lines("postgres")).toEqual(
      expect.arrayContaining([
        "recovery_target_time=2026-10-29 09:00:00+00",
        "port=5432",
        "recovery_target_action=promote",
        "restore_command=wal-g wal-fetch %f %p",
        "archive_mode=on",
        `basic_archive.archive_directory=${run.spool}`,
      ]),
    );
    expect(run.read("pg_ctl")).toContain("stop");
    expect(run.out).toContain("backup: restored");

    // Before this morning's base finished: yesterday's, replayed to the fraction of a second.
    const earlier = pitr(["restore", "--time", "2026-10-29T07:10:00.25Z"]);
    expect(earlier.code).toBe(0);
    expect(earlier.lines("walg")).toContain(`backup-fetch ${earlier.pgdata} base_000000010000000000000004`);
    expect(earlier.lines("postgres")).toContain("recovery_target_time=2026-10-29 07:10:00.25+00");
    // A restore point replays from the newest base unless --base names another.
    const named = pitr(["restore", "--name", "deploy-2026.10.29.1", "--base", "base_000000010000000000000004"]);
    expect(named.code).toBe(0);
    expect(named.lines("walg")).toContain(`backup-fetch ${named.pgdata} base_000000010000000000000004`);
    expect(named.lines("postgres")).toContain("recovery_target_name=deploy-2026.10.29.1");
    // A stop that left the cluster in recovery would replay past the target at its next start.
    const unclean = pitr(["restore", "--latest"], { env: { STUB_CLUSTER_STATE: "shut down in recovery" } });
    expect(unclean.code).toBe(1);
    expect(unclean.out).toContain("did not shut down cleanly");
  });

  test("a restore refuses a running Postgres, a moment outside the window, a missing key and a read-only mount", () => {
    const running = pitr(["restore", "--latest"], { env: { STUB_PG_UP: "0" } });
    expect(running.code).toBe(1);
    expect(running.out).toContain("is running: docker compose stop");
    const before = pitr(["restore", "--time", "2026-10-27T00:00:00Z"]);
    expect(before.code).toBe(1);
    expect(before.out).toContain("no base backup finished before 2026-10-27T00:00:00Z");
    const local = pitr(["restore", "--time", "2026-10-29 09:00"]);
    expect(local.code).toBe(2);
    expect(local.out).toContain("is not a moment in UTC");
    const keyless = pitr(["restore", "--latest"], { env: { BACKUP_PGP_PUBLIC_KEY: publicKey } });
    expect(keyless.code).toBe(1);
    expect(keyless.out).toContain("no armored OpenPGP private key");
    for (const run of [running, before, local, keyless]) {
      expect(run.lines("walg").filter((call) => call.startsWith("backup-fetch"))).toEqual([]);
    }
  });
});

// docker-compose.yml as compose reads it (the docker CLI, no daemon): archiving off unless asked, and the backup
// service with the postgres service's uid, its data read-only and the spool shared.
describe("docker-compose.yml", () => {
  const config = (env: string) => {
    const at = mkdtempSync(join(dir, "compose-"));
    copyFileSync(join(root, "docker-compose.yml"), join(at, "docker-compose.yml"));
    writeFileSync(join(at, ".env"), `POSTGRES_PASSWORD=pw\nCOMPOSE_PROFILES=backup\n${env}`);
    const run = Bun.spawnSync(["docker", "compose", "config", "--format", "json"], {
      cwd: at,
      env: { PATH: process.env.PATH },
    });
    expect(run.stderr.toString()).toBe("");
    return JSON.parse(run.stdout.toString()).services;
  };
  const mounts = (service: { volumes: { source: string; target: string; read_only?: boolean }[] }) =>
    service.volumes.map((volume) => `${volume.source}:${volume.target}${volume.read_only ? ":ro" : ""}`);

  test.skipIf(!Bun.which("docker"))("archiving is off by default, and on with POSTGRES_ARCHIVE_MODE=on", () => {
    const off = config("");
    expect(off.postgres.command).toEqual([
      "postgres",
      "-c",
      "archive_mode=off",
      "-c",
      "archive_library=basic_archive",
      "-c",
      "basic_archive.archive_directory=/wal-spool",
      "-c",
      "archive_timeout=60",
    ]);
    expect(mounts(off.postgres)).toEqual(["pgdata:/var/lib/postgresql", "walspool:/wal-spool"]);
    expect(off.backup.user).toBe("999:999");
    expect(mounts(off.backup)).toEqual(["pgdata:/var/lib/postgresql:ro", "walspool:/wal-spool"]);
    expect(config("POSTGRES_ARCHIVE_MODE=on\n").postgres.command[2]).toBe("archive_mode=on");
    expect(mounts(config("BACKUP_PGDATA_MODE=rw\n").backup)).toContain("pgdata:/var/lib/postgresql");
  });
});
