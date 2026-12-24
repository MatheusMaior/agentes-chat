import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MACHINE_OPS, type MachineRequest, type RunnerAccess } from "@agenteschat/adapters/machine-protocol";
import { DESKTOP_PROGRAMS, DESKTOP_USE_PACKAGES } from "@agenteschat/setup/src/programs";
import type { BrowserViews } from "../../runner/browser-views";
import {
  agentTmpOnDisk,
  configPath,
  DEFAULT_AGENT_UID_RANGE,
  normalizeStored,
  parseUidRange,
  readStoredConfig,
  SYSTEM_RUNNER_HOME,
  writeConfig,
} from "../../runner/config";
import { configFromGrant } from "../../runner/daemon";
import { type HandlerContext, handleRequest, OP_ROUTES } from "../../runner/handlers";
import {
  DESKTOP_APT_PACKAGES,
  DESKTOP_CJK_APT_PACKAGES,
  DESKTOP_DOCK_APT_PACKAGES,
  DESKTOP_LOOK_APT_PACKAGES,
  ISOLATION_APT_PACKAGES,
  installScript,
  RUNNER_BUN_SHA256,
  RUNNER_BUN_VERSION,
} from "../../runner/install-script";
import {
  AGENTS_CGROUP,
  agentCgroup,
  agentLimits,
  agentSlice,
  agentSliceLimitsPath,
  agentTmp,
  agentTmpCleanupPath,
  allAgentsLimitsPath,
  installSystemService,
  SYSTEM_UNIT_PATH,
  systemdSystemUnit,
  systemdUnit,
  systemdVersion,
  systemSliceMemoryPath,
} from "../../runner/service";
import { errorCode, installerPath, removeDirs, tempDir } from "./helpers";

const dirs: string[] = [];
afterEach(() => removeDirs(dirs));

const posix = process.platform !== "win32";
const root = path.resolve(import.meta.dir, "../../../..");

function home() {
  const h = tempDir("system-");
  dirs.push(h);
  return h;
}

const BUN = "/opt/agentes-runner/bin/bun";
const BUNDLE = "/opt/agentes-runner/agentes-runner.mjs";

test("systemd's version, which says whether a scope takes OOMPolicy (253 and later)", () => {
  expect(systemdVersion("systemd 257 (257.13-1~deb13u1)\n+PAM +AUDIT +BPF_FRAMEWORK")).toBe(257);
  expect(systemdVersion("systemd 252 (252.39-1~deb12u1)")).toBe(252);
  expect(systemdVersion("bash: systemctl: command not found")).toBe(0);
});

test("the system unit: root, from boot, a PATH root owns, and tasks outlive a restart", () => {
  expect(SYSTEM_UNIT_PATH).toBe("/etc/systemd/system/agentes-runner.service");
  const unit = systemdSystemUnit({ runtime: BUN, script: BUNDLE, home: SYSTEM_RUNNER_HOME });
  expect(unit).toContain(`ExecStart="${BUN}" "${BUNDLE}" start`);
  expect(unit).toContain('Environment="AGENTES_RUNNER_HOME=/var/lib/agentes-runner"');
  expect(unit).toContain('Environment="PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"');
  expect(unit).toContain("Restart=always");
  expect(unit).toContain("RestartPreventExitStatus=0 2 3");
  expect(unit).toContain("KillMode=process");
  expect(unit).toContain("WantedBy=multi-user.target");
  // No User=: systemd runs a system unit as root.
  expect(unit).not.toContain("User=");
  // Ahead of the agents (agents.slice: 50) for CPU, IO and memory, with nothing their scopes would inherit from it.
  expect(unit).toContain("\nCPUWeight=1000\nIOWeight=1000\nMemoryMin=256M\n");
  for (const inherited of ["Nice=", "IOSchedulingClass=", "OOMScoreAdjust="]) expect(unit).not.toContain(inherited);
  expect(systemdUnit({ runtime: BUN, script: BUNDLE, home: "/home/ada/.agentes-runner" })).not.toContain("CPUWeight");
});

test("config: the mode and the agents' uid range are read and checked", () => {
  expect(normalizeStored({ mode: "system", agentUidRange: [21000, 21099] })).toEqual({
    mode: "system",
    agentUidRange: [21000, 21099],
  });
  expect(normalizeStored({ mode: "user" })).toEqual({ mode: "user" });
  for (const bad of [[999, 2000], [20000, 60000], [30000, 20000], [1.5, 2000], [20000], "20000-29999", null]) {
    expect(normalizeStored({ agentUidRange: bad })).toEqual({});
  }
  expect(normalizeStored({ mode: "root" })).toEqual({});

  expect(parseUidRange("20000-29999")).toEqual([20000, 29999]);
  expect(parseUidRange(" 1000-59999 ")).toEqual([1000, 59999]);
  expect(parseUidRange("21000-21000")).toEqual([21000, 21000]);
  for (const bad of ["999-2000", "20000-60000", "30000-20000", "20000", "a-b", "20000-29999-1", "-1-5", ""]) {
    expect(parseUidRange(bad)).toBeNull();
  }
  expect(DEFAULT_AGENT_UID_RANGE).toEqual([20000, 29999]);
});

test("config: Claude's own login for all agents is off unless its switch is whole, and a new pairing keeps it", () => {
  const on = { refresh: "B" };
  expect(normalizeStored({ claudeSharedLogin: on }).claudeSharedLogin).toEqual(on as never);
  // A version range from an older guard is ignored, so the switch reads the same and nothing restarts over it.
  const ranged = { minVersion: "2.1.300", maxVersion: "2.1.320", ...on };
  expect(normalizeStored({ claudeSharedLogin: ranged })).toEqual(normalizeStored({ claudeSharedLogin: on }));
  const locked = { ...on, refreshLock: ".refresh.lock" };
  expect(normalizeStored({ claudeSharedLogin: locked }).claudeSharedLogin).toEqual(locked as never);
  const stray = { ...on, refreshLock: "../.credentials.json" };
  expect(normalizeStored({ claudeSharedLogin: stray }).claudeSharedLogin).toEqual(on as never);
  for (const bad of [true, {}, { ...on, refresh: "C" }, { minVersion: "2.1.300", maxVersion: "2.1.320" }]) {
    expect(normalizeStored({ claudeSharedLogin: bad })).toEqual({});
  }
  const paired = configFromGrant(
    { mode: "system", claudeSharedLogin: on as never },
    {
      server: "https://app.example.com",
      grant: { machineId: "m", token: "t", name: "n", org: { id: "o", name: "O" } } as never,
      workspace: "/w",
      tools: { commands: true } as never,
      desktop: false,
    },
  );
  expect(paired.claudeSharedLogin).toEqual(on as never);
});

test("pairing the same machine again keeps its allowed services and pause; another machine starts without them", () => {
  const prev = {
    mode: "system",
    server: "https://app.example.com",
    machineId: "m",
    services: ["tcp/11434"],
    paused: { until: null },
  } as never;
  const input = (machineId: string) => ({
    server: "https://app.example.com",
    grant: { machineId, token: "t", name: "n", org: { id: "o", name: "O" } } as never,
    workspace: "/w",
    tools: { commands: true } as never,
    desktop: false,
  });
  const again = configFromGrant(prev, input("m"));
  expect(again.services).toEqual(["tcp/11434"]);
  expect(again.paused).toEqual({ until: null });
  const other = configFromGrant(prev, input("m2"));
  expect(other.services).toBeUndefined();
  expect(other.paused).toBeUndefined();
});

test("config: the auth route is only ever the guard's true, and a new pairing keeps it", () => {
  expect(normalizeStored({ networkAuthRoute: true }).networkAuthRoute).toBe(true);
  expect(normalizeStored({ networkAuthRoute: "true" })).toEqual({});
  const paired = configFromGrant(
    { mode: "system", networkAuthRoute: true },
    {
      server: "https://app.example.com",
      grant: { machineId: "m", token: "t", name: "n", org: { id: "o", name: "O" } } as never,
      workspace: "/w",
      tools: { commands: true } as never,
      desktop: false,
    },
  );
  expect(paired.networkAuthRoute).toBe(true);
});

test("config: each agent's /tmp on disk is only ever true, and a new pairing keeps it", () => {
  expect(normalizeStored({ agentTmpOnDisk: true }).agentTmpOnDisk).toBe(true);
  for (const bad of [false, "true", 1, {}]) expect(normalizeStored({ agentTmpOnDisk: bad })).toEqual({});
  const paired = configFromGrant(
    { mode: "system", agentTmpOnDisk: true },
    {
      server: "https://app.example.com",
      grant: { machineId: "m", token: "t", name: "n", org: { id: "o", name: "O" } } as never,
      workspace: "/w",
      tools: { commands: true } as never,
      desktop: false,
    },
  );
  expect(paired.agentTmpOnDisk).toBe(true);
});

test("config: an organization's runner on the server's own computer takes /tmp on disk from the computer's config", () => {
  const computer = tempDir("computer-");
  dirs.push(computer);
  const org = path.join(computer, "orgs", "0b4e6f2a-5c1d-4e8f-9a7b-3c2d1e0f9a8b");
  writeConfig({ mode: "system", managedBy: "host", orgId: "o1" }, org);
  expect(agentTmpOnDisk(org, computer)).toBe(false);
  writeConfig({ mode: "system", agentTmpOnDisk: true }, computer);
  expect(agentTmpOnDisk(org, computer)).toBe(true);
  // Its own home says so too, and a computer's config that can't be read changes nothing.
  writeFileSync(configPath(computer), "{");
  expect(agentTmpOnDisk(org, computer)).toBe(false);
  writeConfig({ mode: "system", managedBy: "host", orgId: "o1", agentTmpOnDisk: true }, org);
  expect(agentTmpOnDisk(org, computer)).toBe(true);
});

test("a system home paired again stays a system home", () => {
  const grant = { token: "agm_new", machineId: "m2", name: "box", org: { id: "o1", name: "Acme" } };
  const input = {
    server: "https://agentes.test",
    grant,
    workspace: "/srv/agents",
    tools: { claude: true, codex: true, commands: true },
    desktop: false,
  };
  const next = configFromGrant({ mode: "system", agentUidRange: [21000, 21099], token: "agm_old" }, input);
  expect(next).toMatchObject({ mode: "system", agentUidRange: [21000, 21099], token: "agm_new", machineId: "m2" });
  expect(configFromGrant(null, input).mode).toBeUndefined();
});

test.if(posix)("service install --system refuses without root and off Linux, and writes nothing", () => {
  const h = home();
  const unitPath = path.join(h, "unit.service");
  const lines: string[] = [];
  const io = {
    print: (l: string) => lines.push(l),
    run: () => ({ code: 0, output: "" }),
    launch: { runtime: BUN, script: BUNDLE, home: h },
    unitPath,
    booted: true,
  };
  expect(installSystemService({ ...io, uid: 1000, platform: "linux" })).toBe(1);
  expect(lines.join("\n")).toContain("run it as root");
  expect(installSystemService({ ...io, uid: 0, platform: "darwin" })).toBe(1);
  expect(existsSync(unitPath)).toBe(false);
  expect(existsSync(agentSliceLimitsPath(unitPath))).toBe(false);
  expect(existsSync(allAgentsLimitsPath(unitPath))).toBe(false);
  expect(readStoredConfig(h)).toBeNull();
});

test.if(posix)("service install --system: a system home, and it starts only when asked and connected", () => {
  const h = home();
  const unitPath = path.join(h, "etc/systemd/system/agentes-runner.service");
  const calls: string[] = [];
  let lines: string[] = [];
  let fail = "";
  const launch = { runtime: BUN, script: BUNDLE, home: h };
  const install = (o: { start?: boolean; agentUidRange?: [number, number]; booted?: boolean } = {}) => {
    calls.length = 0;
    lines = [];
    return installSystemService({
      print: (l) => lines.push(l),
      run: (file, args) => {
        calls.push(`${file} ${args.join(" ")}`);
        return args.join(" ") === fail ? { code: 1, output: "boom" } : { code: 0, output: "" };
      },
      launch,
      uid: 0,
      platform: "linux",
      unitPath,
      booted: o.booted ?? true,
      memoryBytes: 8 * 2 ** 30,
      ...o,
    });
  };

  // A computer an earlier runner set up: its installer's run writes the new limits over the old, and the reload gives
  // them to slices that start from now (running ones get them as the runner starts: `prepareAgents`).
  mkdirSync(path.dirname(agentSliceLimitsPath(unitPath)), { recursive: true });
  writeFileSync(agentSliceLimitsPath(unitPath), "[Slice]\nMemoryMax=1536M\nTasksMax=1024\nCPUQuota=200%\n");
  // install.sh's first step: before pairing, nothing starts.
  expect(install({ start: false, agentUidRange: [21000, 21099] })).toBe(0);
  expect(calls).toEqual(["systemctl daemon-reload"]);
  expect(readFileSync(unitPath, "utf8")).toBe(systemdSystemUnit(launch));
  expect(readStoredConfig(h)).toEqual({ mode: "system", agentUidRange: [21000, 21099] });
  // Every agent's slice (agents-<uid>.slice) gets the same drop-in for the prefix: the agents share the computer's
  // memory and CPUs, so one agent has none of its own, only an equal weight when they all want the CPUs, and room
  // for threads.
  expect(agentSlice(21003)).toBe("agents-21003.slice");
  expect(agentSliceLimitsPath(unitPath)).toBe(path.join(h, "etc/systemd/system/agents-.slice.d/limits.conf"));
  expect(agentSliceLimitsPath()).toBe("/etc/systemd/system/agents-.slice.d/limits.conf");
  expect(readFileSync(agentSliceLimitsPath(unitPath), "utf8").split("\n")).toEqual([
    "[Slice]",
    "CPUWeight=100",
    "TasksMax=4096",
    "",
  ]);
  // All of them together (agents.slice): a share of the computer's RAM (systemd works it out as it loads the units)
  // where it stops, nothing that only slows it down, and swap for a third of that (8 GiB here: 2048 MiB). With their
  // swap in RAM at 2:1, 87.5% of it, and the rest of the computer stays for the system, the runner and the guard.
  expect(allAgentsLimitsPath(unitPath)).toBe(path.join(h, "etc/systemd/system/agents.slice.d/limits.conf"));
  expect(allAgentsLimitsPath()).toBe("/etc/systemd/system/agents.slice.d/limits.conf");
  expect(readFileSync(allAgentsLimitsPath(unitPath), "utf8").split("\n")).toEqual([
    "[Slice]",
    "MemoryMax=75%",
    "MemorySwapMax=2048M",
    "TasksMax=50%",
    "CPUWeight=50",
    "IOWeight=50",
    "",
  ]);
  // The runner's memory protection holds only as far as its parent's does.
  expect(systemSliceMemoryPath()).toBe("/etc/systemd/system/system.slice.d/agentes-runner.conf");
  expect(readFileSync(systemSliceMemoryPath(unitPath), "utf8")).toBe("[Slice]\nMemoryMin=256M\n");
  // The swap caps follow the RAM the installer sees (rounded down to a MiB).
  expect(agentLimits(4 * 2 ** 30 + 5, false).all).toContain("\nMemorySwapMax=1024M\n");
  // Where their counters are read (memory.events).
  expect(AGENTS_CGROUP).toBe("/sys/fs/cgroup/agents.slice");
  expect(agentCgroup(21003)).toBe("/sys/fs/cgroup/agents.slice/agents-21003.slice");
  // Each agent's own temporary folders: /tmp, /dev/shm and /run/lock in memory, /var/tmp on disk; what it leaves goes
  // after 10 days, 30 in /var/tmp, as in a stock system. The boot removes the image of the agents' /tmp on disk
  // (`r!`), in a root-only folder of the system disk that no workspace path holds.
  expect(agentTmpCleanupPath()).toBe("/etc/tmpfiles.d/agentes-runner.conf");
  expect(agentTmp(21003)).toBe("/run/agentes-runner-tmp/21003/tmp");
  expect(readFileSync(agentTmpCleanupPath(unitPath), "utf8").split("\n")).toEqual([
    "# agentes.chat runner: each agent's own temporary folders",
    "e /run/agentes-runner-tmp/*/* - - - 10d",
    "x /run/agentes-runner-tmp/*/run",
    "e /var/lib/agentes-runner-tmp/*/* - - - 30d",
    "r! /var/cache/agentes-runner-tmp/image",
    "",
  ]);

  // Not connected yet: an unpaired runner would only restart in a loop.
  expect(install()).toBe(0);
  expect(calls).toEqual(["systemctl daemon-reload"]);
  expect(lines.join("\n")).toContain("systemctl enable --now agentes-runner");

  // Connected (the range given at install stays when the installer runs again without it).
  writeConfig(
    {
      ...readStoredConfig(h),
      server: "https://agentes.test",
      machineId: "m1",
      token: "agm_t",
      workspace: h,
      exec: true,
    },
    h,
  );
  expect(install()).toBe(0);
  expect(calls).toEqual([
    "systemctl daemon-reload",
    "systemctl enable agentes-runner",
    "systemctl restart agentes-runner",
  ]);
  expect(readStoredConfig(h)).toMatchObject({ mode: "system", agentUidRange: [21000, 21099], token: "agm_t" });

  fail = "enable agentes-runner";
  expect(install()).toBe(1);
  expect(lines.join("\n")).toContain("boom");
  fail = "";

  // No systemd (a chroot, an image build): the unit is written; starting is up to the person.
  expect(install({ booted: false, start: false })).toBe(0);
  expect(install({ booted: false })).toBe(1);
  expect(calls).toEqual([]);
});

test.if(posix)(
  "service install --host: the server's own computer keeps room for Docker, Postgres and the server",
  () => {
    const h = home();
    const unitPath = path.join(h, "etc/systemd/system/agentes-runner.service");
    const install = (o: { args?: string[] } = {}) =>
      installSystemService({
        print: () => {},
        run: () => ({ code: 0, output: "" }),
        launch: { runtime: BUN, script: BUNDLE, home: h },
        uid: 0,
        platform: "linux",
        unitPath,
        booted: true,
        memoryBytes: 4 * 2 ** 30,
        ...o,
      });
    const dropIns = () =>
      [agentSliceLimitsPath(unitPath), allAgentsLimitsPath(unitPath)].map((f) => readFileSync(f, "utf8"));
    // The smallest computer the setup makes the agents' (4 GB): all of them at half the RAM, and with their swap in
    // RAM at 2:1 they leave 42% (1.7 GiB here). One agent may use all of it.
    expect(install({ args: ["host", "--server", "http://127.0.0.1:3000", "--token-file", `${h}/token`] })).toBe(0);
    expect(dropIns()).toEqual([
      "[Slice]\nCPUWeight=100\nTasksMax=4096\n",
      "[Slice]\nMemoryMax=50%\nMemorySwapMax=682M\nTasksMax=50%\nCPUWeight=50\nIOWeight=50\n",
    ]);
    // The same computer for agents alone: theirs is more of it.
    expect(install()).toBe(0);
    expect(dropIns()).toEqual([
      "[Slice]\nCPUWeight=100\nTasksMax=4096\n",
      "[Slice]\nMemoryMax=75%\nMemorySwapMax=1024M\nTasksMax=50%\nCPUWeight=50\nIOWeight=50\n",
    ]);
  },
);

/** `service install --system --no-start` as root, with the unit at `unitPath`. */
const installNoStart = (unitPath: string, runnerHome: string) =>
  installSystemService({
    print: () => {},
    run: () => ({ code: 0, output: "" }),
    launch: { runtime: BUN, script: BUNDLE, home: runnerHome },
    uid: 0,
    platform: "linux",
    unitPath,
    booted: true,
    start: false,
  });

test.if(posix)(
  "service install --system: systemd's files readable by all under any umask, the home root's alone",
  () => {
    for (const umask of [0o077, 0o022]) {
      const h = home();
      const unitPath = path.join(h, "etc/systemd/system/agentes-runner.service");
      const limits = agentSliceLimitsPath(unitPath);
      const all = allAgentsLimitsPath(unitPath);
      // As a run under umask 077 left them: PID 1 warned at every read.
      mkdirSync(path.dirname(limits), { recursive: true, mode: 0o700 });
      writeFileSync(unitPath, "", { mode: 0o600 });
      writeFileSync(limits, "", { mode: 0o600 });
      const runnerHome = path.join(h, "runner");
      const before = process.umask(umask);
      try {
        expect(installNoStart(unitPath, runnerHome)).toBe(0);
      } finally {
        process.umask(before);
      }
      const files = [
        unitPath,
        path.dirname(limits),
        limits,
        path.dirname(all),
        all,
        runnerHome,
        configPath(runnerHome),
      ];
      expect(files.map((p) => statSync(p).mode & 0o777)).toEqual([0o644, 0o755, 0o644, 0o755, 0o644, 0o700, 0o600]);
    }
  },
);

// A chmod through the link throws EPERM for anyone but root, and as root would change this computer's /dev/null.
test.if(posix && process.getuid?.() !== 0)(
  "service install --system: a unit or drop-in masked (a link to /dev/null) stays masked, /dev/null untouched",
  () => {
    for (const which of [(unit: string) => unit, agentSliceLimitsPath, allAgentsLimitsPath]) {
      const h = home();
      const unitPath = path.join(h, "etc/systemd/system/agentes-runner.service");
      const masked = which(unitPath);
      mkdirSync(path.dirname(masked), { recursive: true });
      symlinkSync("/dev/null", masked);
      expect(installNoStart(unitPath, path.join(h, "runner"))).toBe(0);
      expect(lstatSync(masked).isSymbolicLink()).toBe(true);
    }
  },
);

test("a system-mode runner (root) without workers does no agent work; machine-level ops still answer", async () => {
  const ws = home();
  let system = true;
  const ctx: HandlerContext = { workspaceReal: ws, exec: true, token: "t", systemMode: () => system };
  const scope = { signal: new AbortController().signal, output: () => {} };
  const marker = path.join(ws, "ran");
  const exec = {
    op: "exec",
    command: `touch ${JSON.stringify(marker)}`,
    timeoutSeconds: 10,
    stream: false,
    agent: { id: "a1b2c3d4-0000-4000-8000-000000000001", handle: "ana" },
  } as unknown as MachineRequest;
  expect(await errorCode(() => handleRequest(ctx, exec, scope))).toBe("not_allowed");
  expect(await errorCode(() => handleRequest(ctx, { ...exec, agent: undefined } as MachineRequest, scope))).toBe(
    "not_allowed",
  );
  const read = { op: "read", path: "x", maxBytes: 10 } as unknown as MachineRequest;
  expect(await errorCode(() => handleRequest(ctx, read, scope))).toBe("not_allowed");
  const secret = {
    op: "secret",
    action: "keypair",
    requestId: "req-0001-aaaa",
    agent: exec.agent,
  } as unknown as MachineRequest;
  expect(await errorCode(() => handleRequest(ctx, secret, scope))).toBe("not_allowed");
  expect(existsSync(marker)).toBe(false);
  // Past the system-mode check: this context simply keeps no accounts, access settings, desktops or streams.
  const account = { op: "account", action: "list" } as unknown as MachineRequest;
  expect(await errorCode(() => handleRequest(ctx, account, scope))).toBe("bad_request");
  const reduce = { op: "access.reduce", folders: [] } as unknown as MachineRequest;
  expect(await errorCode(() => handleRequest(ctx, reduce, scope))).toBe("bad_request");
  const desktop = { op: "desktop.session.status", agent: exec.agent } as unknown as MachineRequest;
  expect(await errorCode(() => handleRequest(ctx, desktop, scope))).toBe("desktop_unavailable");
  const stream = {
    op: "stream.open",
    streamId: "s".repeat(43),
    kind: "terminal",
    cols: 80,
    rows: 24,
    agent: exec.agent,
  } as unknown as MachineRequest;
  expect(await errorCode(() => handleRequest(ctx, stream, scope))).toBe("bad_request");
  // Every op has its place. The root process keeps a secret's key and sealed box until the server commits its
  // delivery, the computer's accounts and access settings, the desktops and streams, and the browsers' live views:
  // a stream's or a view's data socket needs the machine token, which no worker holds.
  expect(Object.keys(OP_ROUTES).sort()).toEqual([...MACHINE_OPS].sort());
  expect(MACHINE_OPS.filter((op) => OP_ROUTES[op] === "machine")).toEqual([
    "maestri",
    "secret",
    "account",
    "access.request",
    "access.reduce",
    "access.allow",
    "access.pick",
    // Root refuses it, and every op with a browser profile, until profiles have OS users of their own (ADR 0110).
    "browser.profile.delete",
    "desktop.session.start",
    "desktop.session.stop",
    "desktop.session.status",
    "stream.open",
    "terminal.list",
    "terminal.end",
    // The live view's data socket needs the machine token, which only root holds (ADR 0040 §7.1).
    "browser.view.open",
    // The phones belong to the computer, not to one agent: their lock and adb, simctl and devicectl stay with root.
    "phone.claim",
    "phone.release",
    "phone.install",
    "phone.launch",
    "phone.flow",
    "phone.record",
    "phone.screenshot",
    "phone.logs",
    // Pairing over Wi-Fi puts the phone on the person's adb, like the rest.
    "phone.pair.start",
    "phone.pair.code",
    "phone.pair.status",
    "phone.pair.cancel",
    // Pausing is the whole computer's, set by whoever runs it, not by one agent.
    "pause.set",
    "limits.set",
    "phone.look",
    // The Mac's pick of iPhones on its Wi-Fi, kept beside the phones' locks.
    "phone.wifi",
    // Root takes an agent's holds as that agent's own user, and checks its program is its own (ADR 0176).
    "keep.start",
    "keep.end",
    // Fixing the Mac's own Xcode is the computer's; root answers it can't (no person's screen to ask on).
    "xcode.fix",
    // Looking again for the coding CLIs only reads the computer's PATH: root answers it.
    "clis.check",
    // Root installs a CLI for all the agents' users at once: its own pinned copy, where each of them runs it.
    "cli.install",
    // And fetches it again on the apps' "Try again" (ADR 0228 §6).
    "cli.fetch",
    // Opening Xcode on the Mac, beside its fix (listed in `MACHINE_OPS` order).
    "xcode.open",
    // Repairing an iPhone's test helper is the phones' process's, beside their locks.
    "phone.repair",
    // And starting or shutting down its simulators and emulators.
    "phone.power",
    // A problem report reads the runner's own log and state: root's.
    "report.collect",
    // Lending the computer's internet dials a data socket, which needs the machine token only root holds (ADR 0237).
    "egress.dial",
    "egress.proxy",
    // The proxy a workspace chose (ADR 0262): its user and password stay in root's memory.
    "proxy.set",
    // Whether the workspace uses only lent internet: the guard's file and the loopback proxy are root's.
    "egress.only",
  ]);
  const install = { op: "cli.install", action: "start", tool: "claude" } as unknown as MachineRequest;
  const installer = { ...ctx, cliInstall: () => ({ install: { tool: "claude" as const, state: "running" as const } }) };
  expect(await handleRequest(installer, install, scope)).toEqual({ install: { tool: "claude", state: "running" } });
  expect(await handleRequest(ctx, install, scope)).toEqual({ install: { tool: "claude", state: "unsupported" } });

  if (posix) {
    system = false;
    expect(await errorCode(() => handleRequest(ctx, exec, scope))).toBe("ok");
    expect(existsSync(marker)).toBe(true);
  }
});

test("system mode: root opens a live view itself, keyed by the agent or the profile in lower case", async () => {
  const opened: { key: string; streamId: string }[] = [];
  const views = {
    open: async (key: string, streamId: string) => {
      opened.push({ key, streamId });
      return { opened: true as const };
    },
  } as unknown as BrowserViews;
  let tools: RunnerAccess["tools"] = { claude: false, codex: false, commands: true, browser: true };
  const ctxWith = (browserViews?: BrowserViews): HandlerContext => ({
    workspaceReal: home(),
    exec: true,
    token: "t",
    systemMode: () => true,
    access: () => ({ folders: [], tools }),
    ...(browserViews ? { browserViews } : {}),
  });
  const ctx = ctxWith(views);
  const scope = { signal: new AbortController().signal, output: () => {} };
  const agent = { id: "a1b2c3d4-0000-4000-8000-000000000001", handle: "ana" };
  const streamId = "v".repeat(43);
  const view = (over: Record<string, unknown> = {}) =>
    ({ op: "browser.view.open", streamId, agent, ...over }) as unknown as MachineRequest;
  // No worker serves it: root dials the data socket itself, with the machine token only it holds.
  expect(await handleRequest(ctx, view(), scope)).toEqual({ opened: true });
  const profile = "C0FFEE00-0000-4000-8000-00000000ABCD";
  expect(await handleRequest(ctx, view({ profile: { id: profile } }), scope)).toEqual({ opened: true });
  expect(opened).toEqual([
    { key: agent.id, streamId },
    { key: `profile:${profile.toLowerCase()}`, streamId },
  ]);
  // A profile id that isn't one, a stream id that isn't one, no agent: nothing is dialed.
  expect(await errorCode(() => handleRequest(ctx, view({ profile: { id: "../nope" } }), scope))).toBe("bad_request");
  expect(await errorCode(() => handleRequest(ctx, view({ streamId: "short" }), scope))).toBe("bad_request");
  expect(await errorCode(() => handleRequest(ctx, view({ agent: undefined }), scope))).toBe("bad_request");
  // A runner without live views, and the browser switched off on this computer.
  expect(await errorCode(() => handleRequest(ctxWith(), view(), scope))).toBe("browser_unavailable");
  tools = { ...tools, browser: false };
  expect(await errorCode(() => handleRequest(ctx, view(), scope))).toBe("not_allowed");
  expect(opened).toHaveLength(2);
});

const runScript = (...args: string[]) =>
  spawnSync("sh", ["-s", "--", ...args], { input: installScript("https://agentes.test"), encoding: "utf8" });

test.if(posix)("install.sh: --system needs root, and its flags go with it", () => {
  if (process.getuid?.() !== 0) {
    const r = runScript("--system", "--desktop", "--no-pair", "--no-start");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("run it as root");
    expect(r.stdout).toBe("");
  }
  for (const [args, message] of [
    [["--no-start"], "go with --system"],
    [["--no-pair"], "go with --system"],
    [["--agent-uid-range", "21000-21099"], "go with --system"],
    [["--system", "--agent-uid-range"], "--agent-uid-range needs a value"],
    [["--system", "--no-service"], "use --no-start"],
    [["--system", "--dir", "/srv/agents"], "--dir doesn't go with --system"],
    [["--system", "--no-pair", "--enroll-file", "/run/agentes/enroll-code"], "doesn't go with --no-pair"],
    [["--runner-sha256"], "--runner-sha256 needs a value"],
    [["--runner-sha256", "abc"], "64 lowercase hex digits"],
    [["--runner-sha256", "A".repeat(64)], "64 lowercase hex digits"],
    [["--system", "--host-token-file", "/nonexistent/host-token"], "can't read /nonexistent/host-token"],
    [
      ["--system", "--host-token-file", "/bin/sh", "--enroll-file", "/run/agentes/enroll-code"],
      "doesn't go with --host-token-file",
    ],
    [["--server", "ftp://box"], "--server takes the server's address"],
    [["--server"], "--server needs a value"],
    [["--bogus"], "unknown option: --bogus"],
  ] as const) {
    const r = runScript(...args);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(message);
    expect(r.stdout).toBe("");
  }
  const help = runScript("--help");
  expect(help.status).toBe(0);
  for (const flag of ["--system", "--no-desktop", "--no-pair", "--no-start", "--agent-uid-range", "20000-29999"]) {
    expect(help.stdout).toContain(flag);
  }
  expect(help.stdout).toContain("--runner-sha256");
  expect(help.stdout).toContain("--host-token-file");
  expect(help.stdout).toContain("--enroll-file");
  // Where this computer reaches the server, when the script's address isn't reachable from here.
  const h = home();
  const elsewhere = spawnSync("sh", ["-s", "--", "--server", "http://127.0.0.1:9/", "--no-service"], {
    input: installScript("https://agentes.test"),
    encoding: "utf8",
    env: { ...process.env, HOME: h, AGENTES_RUNNER_HOME: path.join(h, "runner-home") },
  });
  expect(elsewhere.stdout).toContain("◒  Downloading the runner from http://127.0.0.1:9\n");
});

test.if(posix)("install.sh --runner-sha256: a bundle with another SHA-256 is never installed", () => {
  const h = home();
  const served = path.join(h, "served");
  mkdirSync(path.join(served, "runner"), { recursive: true });
  // Stands in for the runner: `pair` fails, so the installer stops right after installing it.
  const bundle = "process.exit(1);\n";
  writeFileSync(path.join(served, "runner", "agentes-runner.mjs"), bundle);
  const sha = createHash("sha256").update(bundle).digest("hex");
  const runnerHome = path.join(h, "runner-home");
  const install = (pin: string) =>
    spawnSync("sh", ["-s", "--", "--runner-sha256", pin, "--no-service"], {
      input: installScript(`file://${served}`),
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: installerPath(dirs),
        HOME: h,
        AGENTES_RUNNER_HOME: runnerHome,
      },
    });
  const installed = path.join(runnerHome, "agentes-runner.mjs");

  const wrong = install("0".repeat(64));
  expect(wrong.status).toBe(1);
  expect(wrong.stderr).toContain("didn't match --runner-sha256");
  expect(existsSync(installed)).toBe(false);
  expect(existsSync(`${installed}.download`)).toBe(false);

  const right = install(sha);
  expect(right.stderr).toContain("connecting this computer failed");
  expect(readFileSync(installed, "utf8")).toBe(bundle);
});

test("install.sh --system: the pinned Bun with its SHA-256, packages without recommends, nothing runs until the end", () => {
  const script = installScript("https://agentes.test");
  expect(script).toContain(`BUN_VERSION='${RUNNER_BUN_VERSION}'`);
  for (const [target, sha] of Object.entries(RUNNER_BUN_SHA256)) {
    expect(sha).toMatch(/^[0-9a-f]{64}$/);
    expect(script).toContain(`${target}) BUN_SHA256='${sha}' ;;`);
  }
  expect(script).toContain('sha256 "$WORK/bun.zip"');
  expect(script).toContain('chown 0:0 "$SYSTEM_DIR" "$SYSTEM_DIR/bin" "$RUNNER_HOME"');
  expect(script).toContain("--no-install-recommends");
  expect(script).toContain("elementary-xfce-icon-theme");
  expect(script).toContain("RUNNER_HOME='/var/lib/agentes-runner'");
  expect(script).toContain("LAUNCHER='/usr/local/bin/agentes-runner'");
  expect(script).toContain("service install --system --no-start");
  expect(script.trimEnd().endsWith('main "$@"')).toBe(true);
});

test.if(posix)(
  "install.sh --system: what keeps the agents apart, without recommends, then the screens' packages; one call with --desktop",
  () => {
    const fake = home();
    const tools = home();
    for (const tool of ["sed", "grep", "dirname", "date", "find"])
      symlinkSync(Bun.which(tool) as string, path.join(tools, tool));
    // The screens' programs, in the folder the installer looks for them in.
    const programs = home();
    for (const [command] of DESKTOP_PROGRAMS)
      writeFileSync(path.join(programs, command), "#!/bin/sh\n", { mode: 0o755 });
    // Root on Linux, as far as the script can tell, with Debian's systemd.
    writeFileSync(path.join(tools, "id"), "#!/bin/sh\necho 0\n", { mode: 0o755 });
    writeFileSync(path.join(tools, "uname"), "#!/bin/sh\necho Linux\n", { mode: 0o755 });
    const systemctl = (features: string) =>
      writeFileSync(path.join(tools, "systemctl"), `#!/bin/sh\necho "systemd 257 (257.9)"\necho "${features}"\n`, {
        mode: 0o755,
      });
    systemctl("+PAM +AUDIT +SECCOMP +BPF_FRAMEWORK +TPM2");
    // apt-get notes its calls (and has none of the packages in $MISSING).
    writeFileSync(
      path.join(fake, "apt-get"),
      '#!/bin/sh\necho "apt-get $*" >> "$LOG"\nfor p in $MISSING; do case " $* " in *" $p "*) exit 100 ;; esac; done\n',
      { mode: 0o755 },
    );
    // The installer as run, up to the first folder it makes: from there on it writes to the computer's own folders.
    const step = (flags: string[], opts: { apt?: boolean; missing?: string[]; bins?: string } = {}) => {
      const d = home();
      const r = spawnSync("/bin/sh", ["-s", "--", "--system", ...flags], {
        input: installScript("https://agentes.test")
          .replace(/^AGENT_BINS=.*$/m, `AGENT_BINS='${opts.bins ?? programs}'`)
          .replace(/main "\$@"\n$/, `mkdir() { exit 0; }\nmain "$@"\n`),
        encoding: "utf8",
        env: {
          PATH: opts.apt === false ? tools : `${fake}:${tools}`,
          LOG: path.join(d, "log"),
          MISSING: (opts.missing ?? []).join(" "),
        },
      });
      const log = path.join(d, "log");
      return {
        status: r.status,
        out: `${r.stdout}${r.stderr}`,
        calls: existsSync(log) ? readFileSync(log, "utf8") : "",
      };
    };
    const update = "apt-get -qq -o DPkg::Lock::Timeout=600 update\n";
    const install = (packages: readonly string[]) =>
      `apt-get -qq -o DPkg::Lock::Timeout=600 install -y --no-install-recommends ${packages.join(" ")}\n`;

    // Ubuntu's systemd has no BPF_FRAMEWORK: no agent's process could start, so nothing is installed.
    systemctl("+PAM +AUDIT +SECCOMP -BPF_FRAMEWORK +TPM2");
    let r = step([]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("--system needs systemd built with BPF_FRAMEWORK");
    expect(r.calls).toBe("");
    systemctl("+PAM +AUDIT +SECCOMP +BPF_FRAMEWORK +TPM2");

    // --system alone, on Debian 12: the names as they are; then the screens' packages in a call of their own, and
    // their theme, CJK fonts and dock, each in its own call where apt has it: a failure only says so.
    // Without a terminal: the title, then each wait once and its line, whole.
    const head = "agentes.chat connect this computer\n";
    const isolation =
      "◒  Installing the packages for the agents' isolation\n◇  The packages for the agents' isolation\n";
    const screensAlone =
      "◒  Installing the packages for the agents' screens\n◇  The packages for the agents' screens\n";
    const screensPackages = [...DESKTOP_APT_PACKAGES, ...DESKTOP_USE_PACKAGES];
    const look = install(DESKTOP_LOOK_APT_PACKAGES);
    const cjk = install(DESKTOP_CJK_APT_PACKAGES);
    const dock = install(DESKTOP_DOCK_APT_PACKAGES);
    expect(DESKTOP_CJK_APT_PACKAGES).toEqual(["fonts-noto-cjk"]);
    expect(DESKTOP_DOCK_APT_PACKAGES).toEqual(["xfce4-docklike-plugin"]);
    r = step([]);
    expect(r.status).toBe(0);
    expect(r.out).toBe(`${head}${isolation}${screensAlone}`);
    // nft for the loopback guard (system mode won't start without it), ss for the bind check, setfacl for the shared
    // folder and the cached repositories. Chrome's libraries come with Google Chrome's own package.
    expect(ISOLATION_APT_PACKAGES).toEqual(["nftables", "iproute2", "acl"]);
    expect(r.calls).toBe(update + install(ISOLATION_APT_PACKAGES) + install(screensPackages) + look + cjk + dock);

    // apt answers but a program of theirs is still not there: said, and the install goes on.
    r = step([], { bins: home() });
    expect(r.status).toBe(0);
    expect(r.out).toContain(`▲  The agents' screens still need ${DESKTOP_PROGRAMS[0][0]}\n`);

    // --no-desktop: the isolation alone.
    r = step(["--no-desktop"]);
    expect(r.status).toBe(0);
    expect(r.out).toBe(`${head}${isolation}`);
    expect(r.calls).toBe(update + install(ISOLATION_APT_PACKAGES));

    // With --desktop: one install with the screens' packages too.
    r = step(["--desktop"]);
    const screens =
      "◒  Installing the packages for the agents' isolation and screens\n◇  The packages for the agents' isolation and screens\n";
    expect(r.out).toBe(`${head}${screens}`);
    expect(r.calls).toBe(update + install([...ISOLATION_APT_PACKAGES, ...screensPackages]) + look + cjk + dock);
    // No Orchis (Ubuntu 22.04): the fonts and the dock are still asked for, each on its own.
    r = step(["--desktop"], { missing: ["orchis-gtk-theme"] });
    expect(r.status).toBe(0);
    expect(r.out).toContain(
      "▲  The agents' screens keep the stock theme: apt has no orchis-gtk-theme librsvg2-common here\n",
    );
    expect(r.calls.endsWith(look + cjk + dock)).toBe(true);
    r = step(["--desktop"], { missing: ["fonts-noto-cjk"] });
    expect(r.status).toBe(0);
    expect(r.out).toContain(
      "▲  The agents' screens show Chinese, Japanese and Korean text as boxes: apt has no fonts-noto-cjk here\n",
    );
    expect(r.calls.endsWith(cjk + dock)).toBe(true);
    // Debian 12, Ubuntu 24.04: the theme and the fonts, and the panel's own dock.
    r = step(["--desktop"], { missing: ["xfce4-docklike-plugin"] });
    expect(r.status).toBe(0);
    expect(r.out).toBe(
      `${head}${screens}▲  The agents' screens keep the panel's own dock: apt has no xfce4-docklike-plugin here\n`,
    );

    // No apt: what to install, by name.
    r = step(["--desktop"], { apt: false });
    expect(r.status).toBe(0);
    expect(r.calls).toBe("");
    expect(r.out).toBe(
      `${head}▲  For the agents' isolation and screens, install these packages (Debian names) with this computer's package manager: ${[...ISOLATION_APT_PACKAGES, ...screensPackages].join(" ")}\n`,
    );
  },
);

test("one Bun for the repo, its image and system-mode computers (1.3.5 or newer)", () => {
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { packageManager: string };
  expect(pkg.packageManager).toBe(`bun@${RUNNER_BUN_VERSION}`);
  expect(readFileSync(path.join(root, "Dockerfile"), "utf8")).toContain(
    `FROM oven/bun:${RUNNER_BUN_VERSION} AS base\n`,
  );
  const [major = 0, minor = 0, patch = 0] = RUNNER_BUN_VERSION.split(".").map(Number);
  expect(major * 1e6 + minor * 1e3 + patch).toBeGreaterThanOrEqual(1_003_005);
});
