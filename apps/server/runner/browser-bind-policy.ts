import { execFile, spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { type AgentUser, networkPrefix, systemLauncher } from "./agent-users";
import { bindCheckArgs, hasLoopback6, POLICY_NOT_IN_FORCE_EXIT, PolicyNotInForce } from "./browser-bind-check";
import { browserBand, browserPortsForUid, checkEphemeralRange, EPHEMERAL_RANGE_FILE } from "./browser-ports";
import { agentSlice, agentTmp, type RunCommand, systemdBooted } from "./service";

/**
 * A systemd unit property or a loaded table is only a claim until a process in the slice proves what the kernel
 * does. The probe waits up to 5 s for its own listener and 2 s on each of root's when refusals are drops.
 */
const runBounded: RunCommand = (file, args) => {
  const result = spawnSync(file, args, { encoding: "utf8", timeout: 30_000 });
  if (result.error) return { code: 127, output: result.error.message };
  return { code: result.status ?? 1, output: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() };
};

type RunResult = ReturnType<RunCommand>;
type RunAsync = (file: string, args: string[], signal?: AbortSignal) => Promise<RunResult>;

const runBoundedAsync: RunAsync = (file, args, signal) =>
  new Promise((resolve) =>
    execFile(
      file,
      args,
      { encoding: "utf8", timeout: 30_000, killSignal: "SIGKILL", signal },
      (error, stdout, stderr) => {
        const exited = typeof error?.code === "number";
        const output = `${stdout ?? ""}${stderr ?? ""}`.trim();
        resolve({
          code: error ? (exited ? (error.code as number) : 127) : 0,
          output: output || (error?.message ?? ""),
        });
      },
    ),
  );

/** A policy's commands, written once: `runSteps` runs them as root waits, `runStepsAsync` while root serves on. */
type Steps<T> = Generator<[file: string, args: string[]], T, RunResult>;

function runSteps<T>(steps: Steps<T>, run: RunCommand): T {
  try {
    for (let next = steps.next(); ; next = steps.next(run(...next.value))) if (next.done) return next.value;
  } finally {
    steps.return(undefined as T);
  }
}

async function runStepsAsync<T>(steps: Steps<T>, run: RunAsync, signal?: AbortSignal): Promise<T> {
  try {
    for (let next = steps.next(); ; next = steps.next(await run(...next.value, signal))) {
      if (next.done) return next.value;
      signal?.throwIfAborted();
    }
  } finally {
    steps.return(undefined as T);
  }
}

/**
 * A listener on an assigned browser port must belong to that port's agent (`ss -Htln -e` output). `holders`: only
 * listeners of those uids count (ss leaves root's uid out, read as 0).
 */
export function conflictingBrowserPorts(
  ssOutput: string,
  uidRange: [number, number],
  holders: [number, number] = [0, Number.MAX_SAFE_INTEGER],
): number[] {
  const [first, last] = browserBand(uidRange);
  const conflicts = new Set<number>();
  const bucket = Math.floor(uidRange[0] / 10_000) * 10_000;
  for (const line of ssOutput.split("\n")) {
    const cols = line.trim().split(/\s+/);
    if (cols[0] !== "LISTEN" || !cols[3]) continue;
    const port = Number(cols[3].slice(cols[3].lastIndexOf(":") + 1));
    if (!Number.isInteger(port) || port < first || port > last) continue;
    const owner = bucket + Math.floor((port - 10_000) / 2);
    const actual = Number(/\buid:(\d+)\b/.exec(line)?.[1] ?? 0);
    if (actual !== owner && actual >= holders[0] && actual <= holders[1]) conflicts.add(port);
  }
  return [...conflicts].sort((a, b) => a - b);
}

/** Root's own listeners on 127.0.0.1 and ::1, for the probe to be refused by; ::1's port is 0 when there is no ::1. */
export interface Decoys {
  ports: [number, number];
  close(): void;
}

/**
 * Bound before `Bun.listen` returns. Whether root's event loop waits on the probe or serves on, the kernel completes
 * handshakes into the backlog: a rule that let the agent in shows as a completed connect.
 *
 * A computer with IPv6 off has no ::1: no decoy there, and the probe makes sure the agent finds none either. Any
 * other failure to listen still refuses the launch.
 */
export function rootDecoys(
  open = (hostname: string): { port: number; stop(force: boolean): void } =>
    Bun.listen({ hostname, port: 0, socket: { data() {} } }),
  loopback6 = hasLoopback6,
): Decoys {
  if (typeof Bun === "undefined") throw new Error("System mode runs the runner on Bun");
  const v4 = open("127.0.0.1");
  try {
    const v6 = open("::1");
    return {
      ports: [v4.port, v6.port],
      close: () => {
        v4.stop(true);
        v6.stop(true);
      },
    };
  } catch (err) {
    if (!loopback6()) return { ports: [v4.port, 0], close: () => v4.stop(true) };
    v4.stop(true);
    throw err;
  }
}

export interface BindPolicyOptions {
  /** The computer's agent uid range: its browser pairs are the band no agent binds in but on its own pair. */
  uidRange: [number, number];
  /** Root's loopback guard (`LoopbackGuard.reconcile`): maps the slice systemd just made before the probe. */
  refresh?: () => void;
  run?: RunCommand;
  /** What the policy's commands run on at the runner's start (`prepareAgentsInBackground`); default `run`'s. */
  runAsync?: RunAsync;
  /** Tests: the computer. */
  systemd?: boolean;
  ephemeralRange?: () => string;
  decoys?: () => Decoys;
  /** `<device>:<inode>` of a folder, or null. */
  folderId?: (dir: string) => string | null;
}

const folderId = (dir: string) => {
  try {
    const st = statSync(dir, { bigint: true });
    return `${st.dev}:${st.ino}`;
  } catch {
    return null;
  }
};

/** Without it systemd ignores `SocketBindAllow=`/`SocketBindDeny=`, and an agent could bind any browser port. */
const BPF_FRAMEWORK = /\+BPF_FRAMEWORK\b/;

/**
 * The agent's slice and its policy, before any of its processes starts: only the band is denied, its own pair
 * excepted. bind(0) matches no rule with ports, so it binds (outside the band, by the ephemeral range).
 */
export function applyBindPolicy(user: AgentUser, opts: BindPolicyOptions) {
  runSteps(bindPolicySteps(user, opts), opts.run ?? runBounded);
}

function* bindPolicySteps(user: AgentUser, opts: BindPolicyOptions): Steps<void> {
  const band = browserBand(opts.uidRange);
  const { cdp, stream } = browserPortsForUid(user.uid);
  const slice = agentSlice(user.uid);
  // A newly allocated agent has no active slice yet. Start the empty slice as
  // root so set-property has a loaded unit to update before any worker enters.
  const started = yield ["systemctl", ["start", slice]];
  if (started.code !== 0) {
    throw new Error(`Cannot start ${slice} for browser bind policy: ${started.output.slice(0, 200)}`);
  }
  // A slice made now is a new cgroup: mapped at once, so the agent's connections are its own from the probe on.
  opts.refresh?.();
  // Clearing and replacing the lists in one call avoids duplicates on restarts.
  const configured = yield [
    "systemctl",
    [
      "set-property",
      "--runtime",
      slice,
      "SocketBindAllow=",
      `SocketBindAllow=tcp:${cdp}-${stream}`,
      "SocketBindDeny=",
      `SocketBindDeny=tcp:${band[0]}-${band[1]}`,
    ],
  ];
  if (configured.code !== 0) {
    throw new Error(`Cannot set ${slice} browser bind policy: ${configured.output.slice(0, 200)}`);
  }
}

/**
 * Must run as root before this agent's worker can start or restart: the bind policy on its slice, then a probe in
 * it (`bind-check`, launched as every agent process is) that proves on this kernel what the agent may bind and
 * reach, and that its /tmp is its own. `PolicyNotInForce` when the kernel still enforces another policy there.
 */
export function ensureBrowserBindPolicy(user: AgentUser, runner: string[], opts: BindPolicyOptions) {
  runSteps(bindCheckSteps(user, runner, opts), opts.run ?? runBounded);
}

/** `ensureBrowserBindPolicy` while root's event loop serves on (the runner's start, `prepareAgentsInBackground`). */
export function ensureBrowserBindPolicyAsync(
  user: AgentUser,
  runner: string[],
  opts: BindPolicyOptions,
  signal?: AbortSignal,
) {
  return runStepsAsync(bindCheckSteps(user, runner, opts), asyncRun(opts), signal);
}

const asyncRun = (opts: BindPolicyOptions): RunAsync => {
  const { run } = opts;
  return opts.runAsync ?? (run ? async (file, args) => run(file, args) : runBoundedAsync);
};

function* bindCheckSteps(user: AgentUser, runner: string[], opts: BindPolicyOptions): Steps<void> {
  if (!(opts.systemd ?? systemdBooted())) {
    throw new Error("System agent browsers require systemd cgroup socket-bind enforcement");
  }
  if (!BPF_FRAMEWORK.test((yield ["systemctl", ["--version"]]).output)) {
    throw new Error(
      "System mode needs systemd built with BPF_FRAMEWORK (systemctl --version shows +BPF_FRAMEWORK, as on Debian 13; Ubuntu's isn't): without it an agent could bind another agent's browser ports",
    );
  }
  const band = browserBand(opts.uidRange);
  // Read again each time: bind(0) must never land in the band, which the bind policy can't see.
  checkEphemeralRange((opts.ephemeralRange ?? (() => readFileSync(EPHEMERAL_RANGE_FILE, "utf8")))(), band);
  const { cdp, stream } = browserPortsForUid(user.uid);
  const slice = agentSlice(user.uid);
  yield* bindPolicySteps(user, opts);
  // Pick currently unused ports. EADDRINUSE is not proof of
  // enforcement, and the child only succeeds for EPERM/EACCES on IPv4+6.
  const network = networkPrefix(user);
  const ss: [string, string[]] = network.length
    ? [network[0] as string, [...network.slice(1), "/usr/bin/ss", "-Htln", "-e"]]
    : ["ss", ["-Htln", "-e"]];
  const sockets = yield ss;
  if (sockets.code !== 0) throw new Error(`Cannot inspect browser bind test ports: ${sockets.output.slice(0, 200)}`);
  // Only another agent there breaks isolation. Host software on the pair (Webmin's default is 10000, the first
  // agent's) is no agent's: agents can't reach it (the loopback table) and the browser refuses a port it doesn't own
  // (`launchChrome`), so the rest of the agent works and only its browser says the port is taken.
  const wrongOwner = conflictingBrowserPorts(sockets.output, [user.uid, user.uid], opts.uidRange);
  if (wrongOwner.length)
    throw new Error(`Another agent listens on agent ${user.uid}'s browser port ${wrongOwner.join(", ")}`);
  const occupied = new Set<number>();
  for (const line of sockets.output.split("\n")) {
    const local = line.trim().split(/\s+/)[3];
    if (line.trim().startsWith("LISTEN") && local) {
      const port = Number(local.slice(local.lastIndexOf(":") + 1));
      if (Number.isInteger(port)) occupied.add(port);
    }
  }
  // Another agent's port at each end of the band, and one on each side of it: a policy left from before a change
  // of the band (wider, narrower, or the earlier runner's deny of every port) gets one of them wrong.
  const freeOther = (port: number) => port !== cdp && port !== stream && !occupied.has(port);
  let first = band[0];
  while (first <= band[1] && !freeOther(first)) first++;
  let last = band[1];
  while (last >= band[0] && !freeOther(last)) last--;
  if (first > band[1]) throw new Error("No free reserved port for browser bind policy self-check");
  // Agents probed side by side (`prepareAgentsInBackground`) would each pick the same free port: each its own start.
  const offset = user.uid % 1000;
  let below = 3000 + offset;
  while (below < band[0] && occupied.has(below)) below++;
  if (below >= band[0]) throw new Error("No free development port for browser bind policy self-check");
  let above = band[1] + 1 + offset;
  while (above <= 65_535 && occupied.has(above)) above++;
  if (above > 65_535) throw new Error("No free port above the band for browser bind policy self-check");
  // As every agent process starts: its slice, its private temporary folders, its user.
  const [launch = "", ...prefix] = systemLauncher(user, true).prefix;
  const decoys = (opts.decoys ?? rootDecoys)();
  let verified: RunResult;
  try {
    verified = yield [
      launch,
      [
        ...prefix,
        ...runner,
        "bind-check",
        ...bindCheckArgs({
          forbidden: [first, last],
          allowed: [occupied.has(cdp) ? 0 : cdp, occupied.has(stream) ? 0 : stream, below, above],
          band,
          decoys: decoys.ports,
        }),
      ],
    ];
  } finally {
    decoys.close();
  }
  if (verified.code === POLICY_NOT_IN_FORCE_EXIT) {
    throw new PolicyNotInForce(
      `Agent ${user.uid}'s isolation doesn't hold in ${slice}: ${verified.output.slice(0, 300)} (systemd still enforces an earlier bind policy there, until systemctl daemon-reexec or a restart)`,
    );
  }
  if (verified.code !== 0) {
    throw new Error(`Agent ${user.uid}'s isolation doesn't hold in ${slice}: ${verified.output.slice(0, 300)}`);
  }
  const seen = /^tmp (\d+:\d+)$/m.exec(verified.output)?.[1];
  const own = (opts.folderId ?? folderId)(agentTmp(user.uid));
  if (!seen || seen !== own) {
    throw new Error(`Agent ${user.uid}'s /tmp isn't its own (${seen ?? "not said"}, its folder ${own ?? "missing"})`);
  }
  const finalSockets = yield ss;
  if (finalSockets.code !== 0)
    throw new Error(`Cannot recheck browser listener owners: ${finalSockets.output.slice(0, 200)}`);
  const finalWrongOwner = conflictingBrowserPorts(finalSockets.output, [user.uid, user.uid], opts.uidRange);
  if (finalWrongOwner.length) {
    throw new Error(`Another agent listens on agent ${user.uid}'s browser port ${finalWrongOwner.join(", ")}`);
  }
}

/**
 * At the runner's start, the listed agents: every policy first, then each agent's `prepare` (its
 * `ensureBrowserBindPolicy`). An agent that fails is logged and left out, and the others serve; its processes stay
 * refused, since each of them proves its isolation again before it starts.
 *
 * systemd up to v258 neither re-attaches an active slice's bind programs when its policy changes nor detaches the
 * ones it replaces when it realizes the slice again (fixed upstream after v258): a slice with processes keeps the
 * earlier policy, and copies of it, all enforced. Re-executing systemd closes the copies (on exec) and attaches each
 * slice's program anew from its policy, stopping nothing; a reload keeps the copies. With every policy set first,
 * the agents whose probe found an older one share one re-execution.
 *
 * Setting the policy (`systemctl set-property` on the slice) also applies the rest of the slice's drop-ins to it,
 * which neither a reload nor a re-execution does for a running slice (systemd 257, checked 2026-11-02): so an agent
 * already running gets new limits (`agentLimits`) here, as the runner starts.
 */
export function prepareAgents(
  users: AgentUser[],
  prepare: (user: AgentUser) => void,
  opts: BindPolicyOptions,
  log: (line: string) => void,
) {
  const failed = (user: AgentUser, err: unknown) =>
    log(`couldn't prepare ${user.user}: ${err instanceof Error ? err.message : String(err)}`);
  const applied = users.filter((user) => {
    try {
      applyBindPolicy(user, opts);
      return true;
    } catch (err) {
      failed(user, err);
      return false;
    }
  });
  const stale = applied.filter((user) => {
    try {
      prepare(user);
    } catch (err) {
      if (err instanceof PolicyNotInForce) return true;
      failed(user, err);
    }
    return false;
  });
  if (!stale.length) return;
  log(`systemd still enforces an earlier bind policy for ${stale.map((u) => u.user).join(", ")}: re-executing it`);
  const reexec = (opts.run ?? runBounded)("systemctl", ["daemon-reexec"]);
  if (reexec.code !== 0) log(`systemctl daemon-reexec failed: ${reexec.output.slice(0, 200)}`);
  for (const user of stale) {
    try {
      prepare(user);
    } catch (err) {
      failed(user, err);
    }
  }
}

/** How many agents `prepareAgentsInBackground` probes at once. */
export const PREPARE_LANES = 8;
/** An agent's check at the runner's start, all its steps: past it the agent's work checks it again synchronously. */
export const PREPARE_DEADLINE_MS = 150_000;

/**
 * `prepareAgents` while the runner already serves: the listed agents' checks run `limit` at a time, after the runner
 * said hello, and the answer is each agent's own wait. An agent asked for moves to the front of the queue and waits
 * only for its own check; one whose probe found an earlier policy waits for the one re-execution after the first pass.
 * The answer settles either way: an agent whose check failed, or didn't end within `deadlineMs` (its commands are
 * then stopped and its lane goes on), is checked again, synchronously, as its worker starts. `signal` (the session's
 * end) stops the running checks and starts no other.
 */
export function prepareAgentsInBackground(
  users: AgentUser[],
  prepare: (user: AgentUser, signal: AbortSignal) => Promise<void>,
  opts: BindPolicyOptions,
  log: (line: string) => void,
  {
    limit = PREPARE_LANES,
    deadlineMs = PREPARE_DEADLINE_MS,
    signal = new AbortController().signal,
    onFailed,
  }: {
    limit?: number;
    deadlineMs?: number;
    signal?: AbortSignal;
    /** An agent's check said no (one that didn't end in time said nothing). */
    onFailed?: (agentId: string, err: unknown) => void;
  } = {},
): (agentId: string) => Promise<void> {
  const failed = (user: AgentUser, err: unknown) =>
    log(`couldn't prepare ${user.user}: ${err instanceof Error ? err.message : String(err)}`);
  const attempt = async (user: AgentUser, retry: boolean) => {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(deadlineMs)]);
    const gaveUp = new Promise<boolean>((r) => deadline.addEventListener("abort", () => r(true), { once: true }));
    try {
      if (await Promise.race([prepare(user, deadline).then(() => false), gaveUp])) {
        if (!signal.aborted) failed(user, `no answer in ${deadlineMs / 1000} s`);
      }
    } catch (err) {
      if (signal.aborted) return false;
      if (!retry && err instanceof PolicyNotInForce) return true;
      failed(user, err);
      onFailed?.(user.id, err);
    }
    return false;
  };
  const lanes = async (queue: AgentUser[], each: (user: AgentUser) => Promise<unknown>) => {
    const lane = async () => {
      for (let user = queue.shift(); user; user = queue.shift()) await each(user);
    };
    await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, lane));
  };
  const queue = [...users];
  const firstPass = new Map(users.map((u) => [u.id, Promise.withResolvers<boolean>()]));
  const stale: AgentUser[] = [];
  signal.addEventListener(
    "abort",
    () => {
      queue.length = 0;
      stale.length = 0;
      for (const pass of firstPass.values()) pass.resolve(false);
    },
    { once: true },
  );
  const retried = lanes(queue, async (user) => {
    const found = await attempt(user, false);
    if (found) stale.push(user);
    firstPass.get(user.id)?.resolve(found);
  }).then(async () => {
    if (!stale.length || signal.aborted) return;
    log(`systemd still enforces an earlier bind policy for ${stale.map((u) => u.user).join(", ")}: re-executing it`);
    const reexec = await asyncRun(opts)("systemctl", ["daemon-reexec"]);
    if (reexec.code !== 0) log(`systemctl daemon-reexec failed: ${reexec.output.slice(0, 200)}`);
    await lanes(stale, (user) => attempt(user, true));
  });
  return async (agentId) => {
    const pass = firstPass.get(agentId);
    if (!pass) return;
    const at = queue.findIndex((u) => u.id === agentId);
    if (at > 0) queue.unshift(...queue.splice(at, 1));
    if (await pass.promise) await retried;
  };
}
