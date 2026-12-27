import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  AGENT_BROWSER_SHA256,
  AGENT_BROWSER_VERSION,
  agentBrowserUrl,
  CHROME_NEEDED,
} from "@agenteschat/adapters/machine-protocol";
import { checkRequirements, failedRequirements, installSteps, lastLine } from "@agenteschat/setup/src/lib";
import { DESKTOP_PROGRAMS, DESKTOP_USE_PACKAGES, REQUIREMENTS_INCOMPLETE } from "@agenteschat/setup/src/programs";
import { TERM_SH } from "@agenteschat/setup/src/term-sh";
import {
  DESKTOP_APT_PACKAGES,
  expiredLinkScript,
  expiredLinkScriptPowerShell,
  GOOGLE_APT,
  GOOGLE_CHROME_LINUX,
  installScript,
  installScriptPowerShell,
  LINK_EXPIRED,
  REQUIREMENTS,
  RUNNER_BUN_SHA256,
  RUNNER_BUN_VERSION,
  RUNNER_BUN_WINDOWS_SHA256,
  SYSTEM_BROWSER_DIR,
  shQuote,
  withoutTrailingSlashes,
} from "../../runner/install-script";
import { launchdPlist, systemdUnit, windowsTaskCommand } from "../../runner/service";
import { installerPath, removeDirs, tempDir } from "./helpers";

const dirs: string[] = [];
afterEach(() => removeDirs(dirs));

/** The bytes the fake GitHub serves as the Bun zip; a test that wants it to match swaps its SHA-256 in. */
const FAKE_ZIP = "not really a zip";

/** A fake `bun`: its version, whether it has Bun.Terminal (`-e`), and anything else it runs goes to $LOG. */
const fakeBun = (version: string, terminal: boolean) =>
  `#!/bin/sh\ncase "$1" in --version) echo ${version} ;; -e) exit ${terminal ? 0 : 1} ;; *) echo "$0 $*" >> "$LOG" ;; esac\n`;
const fakeNode = (version: string) =>
  `#!/bin/sh\ncase "$1" in -v) echo v${version} ;; *) echo "$0 $*" >> "$LOG" ;; esac\n`;

/**
 * A computer for the install script: Linux (or a Mac) on arm64, a curl that serves the runner and
 * `FAKE_ZIP`, an unzip that "unpacks" a Bun 1.4.4, the runtimes given, and the real tools the script uses.
 */
function fakeComputer(runtimes: { bun?: string; homeBun?: string; node?: string }, system = "Linux") {
  const root = tempDir("install-script-");
  dirs.push(root);
  const [fake, sys, home] = ["fake", "sys", "home"].map((d) => path.join(root, d)) as [string, string, string];
  for (const d of [fake, sys, home]) mkdirSync(d);
  const tools: Record<string, string | undefined> = {
    uname: `#!/bin/sh\ncase "$1" in -m) echo ${system === "Darwin" ? "arm64" : "aarch64"} ;; *) echo ${system} ;; esac\n`,
    curl: `#!/bin/sh
while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift 2 ;; -*) shift ;; *) url=$1; shift ;; esac; done
echo "curl $url" >> "$LOG"
case "$url" in *oven-sh*) printf '%s' '${FAKE_ZIP}' > "$out" ;; *) printf '#!/usr/bin/env node\\n' > "$out" ;; esac
`,
    unzip: `#!/bin/sh
while [ $# -gt 0 ]; do case "$1" in -d) dir=$2; shift 2 ;; *) shift ;; esac; done
mkdir -p "$dir/bun-linux-aarch64" && cp "$FAKE_BUN" "$dir/bun-linux-aarch64/bun"
`,
    bun: runtimes.bun,
    node: runtimes.node,
  };
  for (const [name, text] of Object.entries(tools))
    if (text) writeFileSync(path.join(fake, name), text, { mode: 0o755 });
  if (runtimes.homeBun) {
    mkdirSync(path.join(home, ".bun/bin"), { recursive: true });
    writeFileSync(path.join(home, ".bun/bin/bun"), runtimes.homeBun, { mode: 0o755 });
  }
  const fetched = path.join(root, "fetched-bun");
  writeFileSync(fetched, fakeBun(RUNNER_BUN_VERSION, true), { mode: 0o755 });
  for (const tool of [
    "sed",
    "grep",
    "mkdir",
    "chmod",
    "mv",
    "cp",
    "rm",
    "mktemp",
    "cut",
    "sha256sum",
    "shasum",
    "date",
  ]) {
    const real = Bun.which(tool);
    if (real) symlinkSync(real, path.join(sys, tool));
  }
  const log = path.join(root, "log");
  return {
    home,
    fake,
    sys,
    env: { PATH: `${fake}:${sys}`, HOME: home, LOG: log, FAKE_BUN: fetched },
    pinned: path.join(home, ".agentes-runner/runtime/bun"),
    install(script: string, args: string[] = []) {
      const r = spawnSync("/bin/sh", ["-s", "--", ...args], {
        input: script,
        encoding: "utf8",
        env: { PATH: `${fake}:${sys}`, HOME: home, LOG: log, FAKE_BUN: fetched },
      });
      const launcher = path.join(home, ".agentes-runner/bin/agentes-runner");
      return {
        status: r.status,
        out: `${r.stdout}${r.stderr}`,
        err: r.stderr,
        runtime: existsSync(launcher) ? /^exec '([^']+)'/m.exec(readFileSync(launcher, "utf8"))?.[1] : undefined,
        log: existsSync(log) ? readFileSync(log, "utf8") : "",
      };
    },
  };
}

test("shQuote survives single quotes", () => {
  expect(shQuote("plain")).toBe("'plain'");
  expect(shQuote("it's")).toBe("'it'\\''s'");
});

test("the server's address loses the slashes it ends with, read once however long a run of them inside it", () => {
  expect(withoutTrailingSlashes("https://a.example//")).toBe("https://a.example");
  expect(withoutTrailingSlashes("https://a.example//x")).toBe("https://a.example//x");
  expect(withoutTrailingSlashes("///")).toBe("");
  const started = performance.now();
  const run = `https://a.example${"/".repeat(200_000)}x`;
  expect(installScript(` ${run}// `)).toContain(`SERVER='${run}'\n`);
  expect(installScriptPowerShell(`${run}/`)).toContain(run);
  expect(performance.now() - started).toBeLessThan(1000);
});

test("the install script quotes the server URL and is valid sh", () => {
  const script = installScript("https://agentes.chat/");
  expect(script.startsWith("#!/bin/sh\n")).toBe(true);
  expect(script).toContain("set -eu");
  expect(script).toContain("SERVER='https://agentes.chat'\n");
  expect(script).toContain('"$SERVER/runner/agentes-runner.mjs"');
  expect(script).toContain("service install");
  // Device-code connection (ADR 0036 §5): no code from the site; `pair` shows one and waits for the confirmation.
  expect(script).not.toContain("--code");
  expect(script).not.toContain("CODE=");
  expect(script).toContain('set -- pair --server "$SERVER"');
  // A home already connected keeps its connection; one managed by the desktop app is left alone.
  expect(script).toContain("grep -q '\"token\"'");
  expect(script).toContain("managedBy");
  expect(installScript("https://x.test/it's")).toContain("SERVER='https://x.test/it'\\''s'\n");
  // The look of every agentes.chat command line, in sh (packages/setup/src/term-sh.ts).
  expect(script).toContain(`\n${TERM_SH}`);
  if (process.platform !== "win32") {
    const check = spawnSync("sh", ["-n"], { input: script, encoding: "utf8" });
    expect(check.stderr).toBe("");
    expect(check.status).toBe(0);
  }
});

test.skipIf(process.platform === "win32")(
  "runtime order: the computer's Bun with Bun.Terminal, else the pinned Bun checked by SHA-256, else Node with the note",
  () => {
    const script = installScript("https://x.test");
    const matching = script.replace(
      RUNNER_BUN_SHA256["linux-aarch64"],
      createHash("sha256").update(FAKE_ZIP).digest("hex"),
    );
    const bunZip = `curl https://github.com/oven-sh/bun/releases/download/bun-v${RUNNER_BUN_VERSION}/bun-linux-aarch64.zip`;
    const noScreens = "agents get no screens and no terminal on this computer";

    // Node comes after any Bun with Bun.Terminal, on the PATH or in ~/.bun.
    let pc = fakeComputer({ bun: fakeBun("1.3.8", true), node: fakeNode("22.12.0") });
    let r = pc.install(matching);
    expect(r.status).toBe(0);
    expect(r.runtime).toBe(path.join(pc.fake, "bun"));
    expect(r.log).not.toContain("oven-sh");
    expect(r.log).toContain(
      `${path.join(pc.fake, "bun")} ${pc.home}/.agentes-runner/agentes-runner.mjs pair --server https://x.test`,
    );
    pc = fakeComputer({ bun: fakeBun("1.3.1", false), homeBun: fakeBun("1.3.5", true), node: fakeNode("22.12.0") });
    expect(pc.install(matching).runtime).toBe(path.join(pc.home, ".bun/bin/bun"));

    // An older Bun and Node: the pinned Bun, fetched once, then kept.
    pc = fakeComputer({ bun: fakeBun("1.3.1", false), node: fakeNode("22.12.0") });
    r = pc.install(matching);
    expect(r.status).toBe(0);
    expect(r.runtime).toBe(pc.pinned);
    expect(r.log).toContain(bunZip);
    expect(r.out).not.toContain(noScreens);
    r = pc.install(matching);
    expect(r.runtime).toBe(pc.pinned);
    expect(r.log.split(bunZip).length).toBe(2);

    // A download that isn't the pinned zip never runs: Node, and the note on what that runner lacks.
    pc = fakeComputer({ node: fakeNode("22.12.0") });
    r = pc.install(script);
    expect(r.status).toBe(0);
    expect(r.out).toContain(
      `No Bun ${RUNNER_BUN_VERSION}: the download didn't match its checksum, so it was not installed.`,
    );
    expect(r.runtime).toBe(path.join(pc.fake, "node"));
    expect(r.out).toContain(`The runner runs on ${path.join(pc.fake, "node")}, so ${noScreens}`);
    expect(existsSync(pc.pinned)).toBe(false);

    // Nothing to run on.
    r = fakeComputer({ node: fakeNode("20.18.0") }).install(script);
    expect(r.status).toBe(1);
    expect(r.out).toContain("The runner needs Bun 1.3.5 or newer, or Node.js 22 or newer.");
    expect(r.out).toContain("     Bun:    curl -fsSL https://bun.sh/install | bash\n");
    expect(r.runtime).toBeUndefined();
  },
  // Six whole installs, each a shell running real tools: seconds on a busy computer.
  30_000,
);

test.skipIf(process.platform === "win32")(
  "as a person (no root to install it): a Linux computer without Google Chrome is told the command, one with it isn't, a Mac never",
  () => {
    const pc = fakeComputer({ bun: fakeBun(RUNNER_BUN_VERSION, true) });
    const chrome = path.join(pc.home, "none/chrome");
    const script = installScript("https://x.test").replace(
      `CHROME_EXE='${GOOGLE_CHROME_LINUX}'`,
      `CHROME_EXE='${chrome}'`,
    );
    const r = pc.install(script);
    expect(r.status).toBe(0);
    expect(r.out).toContain(CHROME_NEEDED);
    expect(r.out).toContain("https://dl.google.com/linux/direct/google-chrome-stable_current_");
    expect(r.log).not.toContain("apt-get");
    mkdirSync(path.dirname(chrome), { recursive: true });
    writeFileSync(chrome, "#!/bin/sh\n", { mode: 0o755 });
    const again = pc.install(script);
    expect(again.status).toBe(0);
    expect(again.out).not.toContain(CHROME_NEEDED);
    // A Mac's runner installs Google Chrome from Google itself.
    const mac = fakeComputer({ bun: fakeBun(RUNNER_BUN_VERSION, true) }, "Darwin");
    expect(mac.install(script).out).not.toContain(CHROME_NEEDED);
  },
  30_000,
);

test.skipIf(process.platform === "win32")(
  "without a terminal: the marks and whole lines, no line down the left, no color; a refusal in its words",
  () => {
    const pc = fakeComputer({ bun: fakeBun(RUNNER_BUN_VERSION, true) });
    const r = pc.install(installScript("https://x.test"));
    expect(r.status).toBe(0);
    expect(r.out).toStartWith("agentes.chat connect this computer\n◇  Bun 1.5.0 (");
    expect(r.out).toContain("◒  Downloading the runner from https://x.test\n◇  The runner, from https://x.test\n");
    expect(r.out).toContain(
      `●  To use the agentes-runner command, add it to your PATH:\n     export PATH="${pc.home}/.agentes-runner/bin:$PATH"\n`,
    );
    // How long it took, as term.ts's elapsed() writes it.
    expect(r.out).toMatch(/\nDone in \d+s\n$/);
    expect(r.out).not.toContain("\x1b");
    expect(r.out).not.toContain("│");

    const refused = pc.install(installScript("https://x.test"), ["--bogus"]);
    expect(refused.status).toBe(1);
    expect(refused.out).toBe("■  unknown option: --bogus\n");
  },
);

/** A curl that can't download anything: the server answers 404. */
const CURL_404 = '#!/bin/sh\necho "curl: (22) The requested URL returned error: 404" >&2\nexit 22\n';

test.skipIf(process.platform === "win32")(
  "a failure without a terminal ends on why: the last line of stderr, and what the setup shows of it",
  () => {
    const pc = fakeComputer({ bun: fakeBun(RUNNER_BUN_VERSION, true) });
    const pinned = pc.install(installScript("https://x.test"), ["--runner-sha256", "0".repeat(64)]);
    expect(pinned.status).toBe(1);
    expect(pinned.err.trimEnd().split("\n").pop()).toBe(
      "■  the runner download didn't match --runner-sha256, so it was not installed",
    );

    writeFileSync(path.join(pc.fake, "curl"), CURL_404, { mode: 0o755 });
    const missing = pc.install(installScript("https://x.test"));
    expect(missing.status).toBe(1);
    expect(missing.out).toContain("curl: (22) The requested URL returned error: 404\n");
    // The setup's "Setting up the agents' computer failed: …" (packages/setup/src/cli.ts).
    expect(lastLine(missing.out)).toBe("download failed");
  },
);

test.skipIf(process.platform === "win32")(
  "on a terminal, a failed download's output is kept for its last lines, then removed with the installer",
  async () => {
    const pc = fakeComputer({ bun: fakeBun(RUNNER_BUN_VERSION, true) });
    writeFileSync(path.join(pc.fake, "curl"), CURL_404, { mode: 0o755 });
    for (const tool of ["sleep", "stty", "fold", "tail", "tr"]) {
      const real = Bun.which(tool);
      if (real) symlinkSync(real, path.join(pc.sys, tool));
    }
    const tmp = tempDir("tmp-");
    dirs.push(tmp);
    const script = path.join(tmp, "..", `${path.basename(tmp)}-install.sh`);
    writeFileSync(script, installScript("https://x.test"));
    dirs.push(script);
    let out = "";
    const decoder = new TextDecoder();
    let eof = () => {};
    const drained = new Promise<void>((resolve) => {
      eof = resolve;
    });
    const proc = Bun.spawn(["/bin/sh", script], {
      env: { ...pc.env, TMPDIR: tmp, TERM: "xterm-256color" },
      terminal: {
        cols: 80,
        rows: 40,
        data: (_t, bytes) => {
          out += decoder.decode(bytes);
        },
        exit: () => eof(),
      },
    });
    const [code] = await Promise.all([proc.exited, drained]);
    expect(code).toBe(1);
    expect(out).toContain("curl: (22) The requested URL returned error: 404");
    expect(out).toContain("download failed");
    expect(readdirSync(tmp)).toEqual([]);
  },
  20_000,
);

test.skipIf(process.platform === "win32")(
  "Ctrl-C at the code stops the installer too, on 130, not as a failure",
  () => {
    const dir = tempDir("install-");
    dirs.push(dir);
    const site = path.join(dir, "site");
    mkdirSync(path.join(site, "runner"), { recursive: true });
    // Stands in for the runner: `pair` ends as Ctrl-C ends it.
    writeFileSync(path.join(site, "runner", "agentes-runner.mjs"), "process.exit(130);\n");
    const r = spawnSync("sh", ["-s", "--", "--no-service"], {
      input: installScript(`file://${site}`),
      env: {
        ...process.env,
        PATH: installerPath(dirs),
        AGENTES_RUNNER_HOME: path.join(dir, "home"),
      },
      encoding: "utf8",
    });
    expect(r.status).toBe(130);
    expect(r.stderr).not.toContain("connecting this computer failed");
  },
);

test.skipIf(process.platform === "win32")(
  "Ctrl-C at the code interrupts the installer's whole group: it waits for pair's last lines, then ends on 130",
  async () => {
    const dir = tempDir("install-");
    dirs.push(dir);
    const site = path.join(dir, "site");
    mkdirSync(path.join(site, "runner"), { recursive: true });
    // Stands in for pair at its code: Ctrl-C there interrupts every process of the terminal's group, the
    // installer's shell too, and pair says Canceled a moment later.
    writeFileSync(
      path.join(site, "runner", "agentes-runner.mjs"),
      'process.on("SIGINT", () => {});\nprocess.kill(0, "SIGINT");\nsetTimeout(() => { console.log("■  Canceled"); process.exit(130); }, 300);\n',
    );
    // dash, Debian's and Ubuntu's sh, stops at once on an interrupt it doesn't catch.
    const proc = Bun.spawn([Bun.which("dash") ?? "sh", "-s", "--", "--no-service"], {
      stdin: new Blob([installScript(`file://${site}`)]),
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        PATH: installerPath(dirs),
        AGENTES_RUNNER_HOME: path.join(dir, "home"),
      },
      // A process group of its own, which the interrupt stays in.
      detached: true,
    });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    await proc.exited;
    expect(proc.signalCode).toBeNull();
    expect(proc.exitCode).toBe(130);
    expect(stdout).toEndWith("■  Canceled\n");
    expect(stderr).not.toContain("connecting this computer failed");
  },
  20_000,
);

test.skipIf(process.platform === "win32")("a download cut short runs nothing: everything is inside main", () => {
  const script = installScript("https://x.test");
  const empty = tempDir("cut-");
  dirs.push(empty);
  const lastLine = script.trimEnd().lastIndexOf("\n");
  for (const cut of [script.slice(0, lastLine), script.slice(0, Math.floor(script.length / 2))]) {
    // No command on the PATH: running one would say it isn't found.
    const r = spawnSync("/bin/sh", ["-s"], { input: cut, encoding: "utf8", env: { PATH: empty } });
    expect(r.stdout).toBe("");
    expect(r.stderr).not.toContain("not found");
  }
});

test("every Bun build the installer picks has its SHA-256", () => {
  const picked = new Set([...installScript("https://x.test").matchAll(/BUN_TARGET=([\w-]+)/g)].map((m) => m[1]));
  expect([...picked].sort()).toEqual(Object.keys(RUNNER_BUN_SHA256).sort());
  for (const sha of Object.values(RUNNER_BUN_SHA256)) expect(sha).toMatch(/^[0-9a-f]{64}$/);
});

test.skipIf(process.platform === "win32")("--enroll-file reaches pair, also in a home already connected", () => {
  const dir = tempDir("install-");
  dirs.push(dir);
  const site = path.join(dir, "site");
  const calls = path.join(dir, "calls");
  mkdirSync(path.join(site, "runner"), { recursive: true });
  // Stands in for the runner: notes the arguments of each run, and whether it trusts the system's certificates.
  writeFileSync(
    path.join(site, "runner", "agentes-runner.mjs"),
    `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(calls)}, [...process.argv.slice(2), "CA=" + process.env.NODE_USE_SYSTEM_CA].join(" ") + "\\n");\n`,
  );
  const home = path.join(dir, "home");
  mkdirSync(home);
  writeFileSync(path.join(home, "config.json"), '{ "token": "agm_x" }\n');
  const install = (...args: string[]) =>
    spawnSync("sh", ["-s", "--", ...args, "--no-service"], {
      input: installScript(`file://${site}`),
      env: { ...process.env, PATH: installerPath(dirs), AGENTES_RUNNER_HOME: home },
      encoding: "utf8",
    });

  expect(install().status).toBe(0);
  expect(existsSync(calls)).toBe(false);
  const run = install("--enroll-file", "/run/agentes/enroll-code", "--dir", "/srv/work");
  expect(run.stderr).toBe("");
  expect(run.status).toBe(0);
  expect(readFileSync(calls, "utf8")).toBe(
    `pair --server file://${site} --enroll-file /run/agentes/enroll-code --dir /srv/work CA=1\n`,
  );
});

test.skipIf(process.platform === "win32")(
  "this server's computer: alone on a Mac or on Linux as another user (simple mode), never paired; as root only with --system",
  () => {
    const mac = fakeComputer({ bun: fakeBun(RUNNER_BUN_VERSION, true) }, "Darwin");
    const token = path.join(mac.home, "host-computer-token");
    writeFileSync(token, "t".repeat(64), { mode: 0o644 });
    const args = ["--server", "http://127.0.0.1:3000", "--host-token-file", token, "--no-exec"];
    const run = mac.install(installScript("https://agentes.test"), args);
    expect(run.status).toBe(0);
    expect(run.log).toContain("curl http://127.0.0.1:3000/runner/agentes-runner.mjs");
    expect(run.log).toContain(`service install --host --server http://127.0.0.1:3000 --token-file ${token} --no-exec`);
    expect(run.log).not.toContain(" pair ");
    expect(statSync(token).mode & 0o777).toBe(0o600);
    // The service is how it keeps up with the server, so there's no leaving it out.
    const noService = mac.install(installScript("https://agentes.test"), [...args, "--no-service"]);
    expect(noService.status).toBe(1);
    expect(noService.out).toContain("--host-token-file installs the service");

    // Connected as one of the person's computers: its launchd agent stays theirs.
    const paired = fakeComputer({ bun: fakeBun(RUNNER_BUN_VERSION, true) }, "Darwin");
    mkdirSync(path.join(paired.home, ".agentes-runner"), { recursive: true });
    writeFileSync(path.join(paired.home, ".agentes-runner/config.json"), '{ "token": "agm_x" }\n');
    const refused = paired.install(installScript("https://agentes.test"), ["--host-token-file", token]);
    expect(refused.status).toBe(1);
    expect(refused.out).toContain("already connected to agentes.chat as a computer");
    expect(refused.log).toBe("");

    // Linux as a user other than root: the setup's simple mode, the agents sharing that user (ADR 0153 §5).
    const user = fakeComputer({ bun: fakeBun(RUNNER_BUN_VERSION, true) });
    writeFileSync(path.join(user.fake, "id"), "#!/bin/sh\necho 1001\n", { mode: 0o755 });
    const simple = user.install(installScript("https://agentes.test"), args);
    expect(simple.status).toBe(0);
    expect(simple.log).toContain(
      `service install --host --server http://127.0.0.1:3000 --token-file ${token} --no-exec`,
    );
    expect(simple.log).not.toContain(" pair ");

    // As root on Linux, each agent its own user: --system.
    const root = fakeComputer({ bun: fakeBun(RUNNER_BUN_VERSION, true) });
    writeFileSync(path.join(root.fake, "id"), "#!/bin/sh\necho 0\n", { mode: 0o755 });
    const alone = root.install(installScript("https://agentes.test"), ["--host-token-file", token]);
    expect(alone.status).toBe(1);
    expect(alone.out).toContain("go with --system");
    expect(alone.log).toBe("");
  },
);

/** Root on Linux, with the system mode's folders in the test's own and the pinned Bun's download matching. */
function rootLinux() {
  const pc = fakeComputer({});
  writeFileSync(path.join(pc.fake, "id"), "#!/bin/sh\necho 0\n", { mode: 0o755 });
  writeFileSync(
    path.join(pc.fake, "systemctl"),
    '#!/bin/sh\necho "systemd 257 (257.9)"\necho "+PAM +BPF_FRAMEWORK"\n',
    {
      mode: 0o755,
    },
  );
  writeFileSync(path.join(pc.fake, "chown"), "#!/bin/sh\n", { mode: 0o755 });
  symlinkSync(Bun.which("dirname") as string, path.join(pc.fake, "dirname"));
  for (const tool of ["ls", "head", "cat", "printf", "find"]) {
    const real = Bun.which(tool);
    if (real && !existsSync(path.join(pc.sys, tool))) symlinkSync(real, path.join(pc.sys, tool));
  }
  const at = (dir: string) => path.join(pc.home, "system", dir);
  const script = installScript("https://agentes.test")
    .replace(RUNNER_BUN_SHA256["linux-aarch64"], createHash("sha256").update(FAKE_ZIP).digest("hex"))
    // The fake computer is an arm64 one: its agent-browser is what fakeComputer's curl serves for any other download.
    .replace(AGENT_BROWSER_SHA256["linux-arm64"], createHash("sha256").update("#!/usr/bin/env node\n").digest("hex"))
    .replaceAll(shQuote(SYSTEM_BROWSER_DIR), shQuote(at("opt/browser")))
    .replaceAll("'/opt/agentes-runner'", shQuote(at("opt")))
    .replaceAll("'/var/lib/agentes-runner'", shQuote(at("var")))
    .replaceAll("'/usr/local/bin/agentes-runner'", shQuote(at("bin/agentes-runner")))
    .replace(/^AGENT_BINS=.*$/m, `AGENT_BINS=${shQuote(at("bin"))}`)
    .replace(/^CLAUDE_EXE=.*$/m, `CLAUDE_EXE=${shQuote(at("bin/claude"))}`)
    .replace(/^CODEX_EXE=.*$/m, `CODEX_EXE=${shQuote(at("bin/codex"))}`)
    .replace(/^CHROME_EXE=.*$/m, `CHROME_EXE=${shQuote(at("google/chrome/chrome"))}`)
    .replace(/^CHROME_KEYRING=.*$/m, `CHROME_KEYRING=${shQuote(at("keyrings/google-chrome.gpg"))}`)
    .replace(/^CHROME_SOURCES=.*$/m, `CHROME_SOURCES=${shQuote(at("apt/sources.list.d/google-chrome.sources"))}`)
    .replace(/^CHROME_UPDATES=.*$/m, `CHROME_UPDATES=${shQuote(at("systemd/agentes-chrome-update"))}`)
    .replace(/^CHROME_DESKTOP=.*$/m, `CHROME_DESKTOP=${shQuote(at("applications/google-chrome.desktop"))}`);
  return { ...pc, at, script };
}

test.skipIf(process.platform === "win32")(
  "install.sh --system: what it installs has the same modes under any umask (a provisioner's 077 included)",
  () => {
    const modes = (umask: string) => {
      const pc = rootLinux();
      // The computer's own /usr/local/bin.
      mkdirSync(pc.at("bin"), { recursive: true, mode: 0o755 });
      const r = pc.install(`umask ${umask}\n${pc.script}`, ["--system", "--desktop", "--no-pair", "--no-start"]);
      expect(r.status).toBe(0);
      expect(r.log).toContain("service install --system --no-start");
      expect(r.out).toContain(
        `●  The agentes-runner command is ${pc.at("bin/agentes-runner")}. To check this computer's connection:\n     agentes-runner status\n\nDone in `,
      );
      return Object.fromEntries(
        readdirSync(pc.at(""), { recursive: true })
          .map(String)
          .filter((p) => p !== "bin")
          .map((p) => [p, (lstatSync(pc.at(p)).mode & 0o777).toString(8)]),
      );
    };
    const strict = modes("077");
    // The agents' users run the runner on its Bun; root alone reads its home (the token).
    expect(strict).toEqual({
      opt: "755",
      "opt/bin": "755",
      "opt/bin/bun": "755",
      // Its agent-browser (arm64 here), for every agent's user to run.
      "opt/browser": "755",
      [`opt/browser/agent-browser-${AGENT_BROWSER_VERSION}`]: "755",
      "opt/agentes-runner.mjs": "644",
      "bin/agentes-runner": "755",
      var: "700",
    });
    expect(modes("022")).toEqual(strict);
  },
  // Two whole installs, each a shell running real tools.
  30_000,
);

/** What the fake downloads serve for agent-browser. */
const FAKE_AB = "not really agent-browser";
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * Root on x86_64 Linux with its Bun already at the pinned version, a curl that serves agent-browser, and apt with
 * Google's repository: its `apt-get install google-chrome-stable` puts a Chrome (156.0.8078.79) where its package
 * does, unless `aptFails` names a package it fails on; `systemctl` logs what it is asked; `gpg` reads Google's key with fingerprint `fingerprint`; the
 * computer's default browser is Firefox.
 */
function rootX64(opts: { fingerprint?: string; aptFails?: string; arm?: boolean } = {}) {
  const pc = rootLinux();
  const fake = (name: string, text: string) => writeFileSync(path.join(pc.fake, name), text, { mode: 0o755 });
  fake("uname", `#!/bin/sh\ncase "$1" in -m) echo ${opts.arm ? "aarch64" : "x86_64"} ;; *) echo Linux ;; esac\n`);
  mkdirSync(pc.at("opt/bin"), { recursive: true });
  writeFileSync(pc.at("opt/bin/bun"), fakeBun(RUNNER_BUN_VERSION, true), { mode: 0o755 });
  fake(
    "curl",
    `#!/bin/sh
while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift 2 ;; -*) shift ;; *) url=$1; shift ;; esac; done
echo "curl $url" >> "$LOG"
case "$url" in
  *agent-browser*) printf '%s' '${FAKE_AB}' > "$out" ;;
  *linux_signing_key.pub) printf 'armored key' > "$out" ;;
  *) printf '#!/usr/bin/env node\\n' > "$out" ;;
esac
`,
  );
  const chrome = pc.at("google/chrome/chrome");
  fake(
    "apt-get",
    `#!/bin/sh
echo "apt-get $*" >> "$LOG"
case " $* " in *" ${opts.aptFails ?? "none"} "*) exit 100 ;; esac
case "$*" in *google-chrome-stable*)
  mkdir -p '${path.dirname(chrome)}'
  printf '#!/bin/sh\\necho "Google Chrome 156.0.8078.79 "\\n' > '${chrome}' && chmod 755 '${chrome}' ;;
  *" tigervnc-standalone-server "*)
    mkdir -p '${pc.at("bin")}'
    for cmd in ${DESKTOP_PROGRAMS.map(([cmd]) => cmd).join(" ")}; do
      printf '#!/bin/sh\\n' > '${pc.at("bin")}'/"$cmd" && chmod 755 '${pc.at("bin")}'/"$cmd"
    done ;;
esac
`,
  );
  fake("dpkg", `#!/bin/sh\n[ "$1" = --print-architecture ] && echo ${opts.arm ? "arm64" : "amd64"}\n`);
  fake(
    "systemctl",
    '#!/bin/sh\necho "systemctl $*" >> "$LOG"\necho "systemd 257 (257.9)"\necho "+PAM +BPF_FRAMEWORK"\n',
  );
  fake("dpkg-statoverride", '#!/bin/sh\n[ "$1" = --list ] && exit 1\necho "dpkg-statoverride $*" >> "$LOG"\n');
  fake(
    "gpg",
    `#!/bin/sh
echo "gpg $*" >> "$LOG"
case " $* " in
  *" --show-keys "*) printf 'pub:-:4096:1:7721F63BD38B4796:1460440619:::-:::scSC::::::23::0:\\nfpr:::::::::%s:\\n' '${opts.fingerprint ?? GOOGLE_APT.fingerprint}' ;;
  *" --dearmor "*) while [ $# -gt 1 ]; do [ "$1" = -o ] && out=$2; shift; done; printf 'binary key' > "$out" ;;
esac
`,
  );
  fake(
    "update-alternatives",
    `#!/bin/sh
case "$1" in
  --query) [ "$2" = x-www-browser ] && printf 'Name: x-www-browser\\nStatus: auto\\nValue: /usr/bin/firefox\\n' ;;
  *) echo "update-alternatives $*" >> "$LOG" ;;
esac
exit 0
`,
  );
  const script = pc.script
    .replace(AGENT_BROWSER_SHA256["linux-x64"], sha256(FAKE_AB))
    // rootLinux pinned arm64's agent-browser to what its curl serves; this curl serves FAKE_AB.
    .replace(sha256("#!/usr/bin/env node\n"), sha256(FAKE_AB));
  const browser = (p = "") => pc.at(path.join("opt/browser", p));
  const run = (text = script, more: string[] = ["--no-start"]) => pc.install(text, ["--system", "--no-pair", ...more]);
  return { ...pc, script, browser, run, chrome };
}

const read = (file: string) => readFileSync(file, "utf8");

/** The apt call that installs the agents' screens, as the fake apt-get logs it. */
const SCREENS_APT = `apt-get -qq -o DPkg::Lock::Timeout=600 install -y --no-install-recommends ${[
  ...DESKTOP_APT_PACKAGES,
  ...DESKTOP_USE_PACKAGES,
].join(" ")}\n`;

test.skipIf(process.platform === "win32")(
  "a person's install on Linux: the agents' screens out of the box, as root or with sudo asking no password, else the one command",
  () => {
    const linux = (opts: { uid?: number; sudo?: boolean; apt?: boolean; broken?: boolean } = {}) => {
      const pc = fakeComputer({ bun: fakeBun(RUNNER_BUN_VERSION, true) });
      const fake = (name: string, text: string) => writeFileSync(path.join(pc.fake, name), text, { mode: 0o755 });
      if (opts.uid !== undefined) fake("id", `#!/bin/sh\necho ${opts.uid}\n`);
      const bin = path.join(pc.home, "bin-of-all");
      mkdirSync(bin, { recursive: true });
      // apt-get puts the screens' programs where the agents look for them, unless it installs none (`broken`).
      const programs = DESKTOP_PROGRAMS.map(
        ([cmd]) => `printf '#!/bin/sh\\n' > '${bin}/${cmd}'; chmod 755 '${bin}/${cmd}'`,
      );
      if (opts.apt !== false) {
        fake("apt-get", `#!/bin/sh\necho "apt-get $*" >> "$LOG"\n${opts.broken ? "" : programs.join("\n")}\n`);
      }
      // What the installer checks them with, on a computer whose PATH has the fakes alone.
      const find = Bun.which("find");
      if (find && !existsSync(path.join(pc.sys, "find"))) symlinkSync(find, path.join(pc.sys, "find"));
      // sudo without a password: it says what it was asked, and runs apt-get (env's job) itself.
      if (opts.sudo) {
        fake("sudo", '#!/bin/sh\necho "sudo $*" >> "$LOG"\n[ "$2" = env ] || exit 0\nshift 3\nexec "$@"\n');
      }
      const script = installScript("https://x.test").replace(/^AGENT_BINS=.*$/m, `AGENT_BINS=${shQuote(bin)}`);
      return { ...pc, install: (args: string[] = []) => pc.install(script, args) };
    };
    const command = "curl -fsSL https://x.test/api/machines/install.sh | sudo sh -s -- --requirements desktop";

    // As root: apt as it is.
    let r = linux({ uid: 0 }).install();
    expect(r.status).toBe(0);
    expect(r.log).toContain(SCREENS_APT);
    expect(r.out).toContain("◇  The packages for the agents' screens\n");

    // apt says it went well, but a program is still missing: named, and the computer connects all the same.
    r = linux({ uid: 0, broken: true }).install();
    expect(r.status).toBe(0);
    expect(r.out).toContain("The agents' screens still need Xtigervnc");
    expect(r.out).toContain("Done in ");

    // A person whose sudo asks no password: through sudo, the same packages.
    r = linux({ uid: 1000, sudo: true }).install();
    expect(r.status).toBe(0);
    expect(r.log).toContain("sudo -n true\n");
    expect(r.log).toContain(`sudo -n env DEBIAN_FRONTEND=noninteractive ${SCREENS_APT}`);
    expect(r.log).toContain(SCREENS_APT);

    // Neither: nothing installed, the one command that does it.
    r = linux({ uid: 1000 }).install();
    expect(r.status).toBe(0);
    expect(r.log).not.toContain("apt-get");
    expect(r.out).toContain(
      `The agents' screens need packages only root installs. To install them:\n     ${command}\n`,
    );

    // No apt (not Debian or Ubuntu): their Debian names for this computer's package manager.
    r = linux({ uid: 0, apt: false }).install();
    expect(r.status).toBe(0);
    expect(r.out).toContain("This computer has no apt (Debian, Ubuntu), so the agents' screens weren't installed.");
    expect(r.out).toContain(DESKTOP_APT_PACKAGES.join(" "));

    // --no-desktop: none of it, and their tool off on the computer.
    r = linux({ uid: 0 }).install(["--no-desktop"]);
    expect(r.status).toBe(0);
    expect(r.log).not.toContain("apt-get");
    expect(r.log).toContain(" tools disable desktop\n");
    expect(r.out).not.toContain(command);

    // A Mac: nothing of it.
    const mac = fakeComputer({ bun: fakeBun(RUNNER_BUN_VERSION, true) }, "Darwin");
    r = mac.install(installScript("https://x.test"));
    expect(r.out).not.toContain("agents' screens");
  },
  60_000,
);

test.skipIf(process.platform === "win32")(
  "install.sh --system: the agents' screens by default, none with --no-desktop",
  () => {
    const isolation = "apt-get -qq -o DPkg::Lock::Timeout=600 install -y --no-install-recommends nftables iproute2 acl";
    // By default the screens go in a call of their own, after the isolation's, whose failure only warns.
    const pc = rootX64();
    const r = pc.run();
    expect(r.status).toBe(0);
    expect(r.log).toContain(`${isolation}\n`);
    expect(r.log).toContain(SCREENS_APT);
    expect(read(pc.at("applications/google-chrome.desktop"))).toContain("NoDisplay=true\n");
    const failing = rootX64({ aptFails: "tigervnc-standalone-server" }).run(undefined, ["--no-start"]);
    expect(failing.status).toBe(0);
    expect(failing.out).toContain("Installing the packages for the agents' screens failed");
    // Asked for (--desktop, as the fleet's and the setup's installs do): one call, and its failure fails the install.
    const asked = rootX64().run(undefined, ["--desktop", "--no-start"]);
    expect(asked.log).toContain(`${isolation} ${[...DESKTOP_APT_PACKAGES, ...DESKTOP_USE_PACKAGES].join(" ")}\n`);
    const askedFailing = rootX64({ aptFails: "tigervnc-standalone-server" }).run(undefined, [
      "--desktop",
      "--no-start",
    ]);
    expect(askedFailing.status).not.toBe(0);
    const off = rootX64().run(undefined, ["--no-desktop", "--no-start"]);
    expect(off.status).toBe(0);
    expect(off.log).toContain("install -y --no-install-recommends nftables iproute2 acl\n");
    expect(off.log).not.toContain("tigervnc");
  },
  30_000,
);

test.skipIf(process.platform === "win32")(
  "install.sh --system: Google Chrome stable from Google's apt repository, its key checked, updated like the rest",
  () => {
    const pc = rootX64();
    const r = pc.run(pc.script, ["--desktop", "--no-start"]);
    expect(r.status).toBe(0);
    // Google's key, refused unless it is the one we know, into the keyring Chrome's own package writes.
    expect(r.log).toContain(`curl ${GOOGLE_APT.key}\n`);
    expect(r.log).toMatch(/gpg --batch --show-keys --with-colons \S+\/key\.asc\n/);
    expect(read(pc.at("keyrings/google-chrome.gpg"))).toBe("binary key");
    // The repository as the package itself sets it up, so its own setup rewrites it as it is.
    expect(read(pc.at("apt/sources.list.d/google-chrome.sources"))).toBe(
      [
        "### THIS FILE IS AUTOMATICALLY CONFIGURED ###",
        "# Changes to this file will not be preserved.",
        "# This file will not be recreated if removed.",
        "X-Repolib-Name: Google Chrome",
        "Types: deb",
        "URIs: https://dl.google.com/linux/chrome-stable/deb/",
        "Suites: stable",
        "Components: main",
        "Architectures: amd64",
        `Signed-By: ${pc.at("keyrings/google-chrome.gpg")}`,
        "",
      ].join("\n"),
    );
    expect(r.log).toContain(
      "apt-get -qq -o DPkg::Lock::Timeout=600 install -y --no-install-recommends google-chrome-stable\n",
    );
    // Its sandbox helper never set-user-id root, for this install and every upgrade, before the package lands.
    expect(r.log).toContain(`dpkg-statoverride --add root root 0755 ${pc.at("google/chrome/chrome-sandbox")}\napt-get`);
    // Upgraded every 6 hours by a timer of its own, whether or not the computer updates itself; never pinned.
    expect(read(pc.at("systemd/agentes-chrome-update.timer"))).toContain("OnCalendar=00/6:00\nRandomizedDelaySec=1h\n");
    expect(read(pc.at("systemd/agentes-chrome-update.service"))).toContain(
      "install -y --only-upgrade --no-install-recommends google-chrome-stable'\n",
    );
    expect(r.log).toContain("systemctl enable --now agentes-chrome-update.timer\n");
    // The computer's default browser stays its own.
    expect(r.log).toContain("update-alternatives --set x-www-browser /usr/bin/firefox\n");
    // The agents' menus offer no second Chrome on the default profile.
    expect(read(pc.at("applications/google-chrome.desktop"))).toContain("NoDisplay=true\n");
    expect(r.out).toContain("Google Chrome 156.0.8078.79, upgraded every 6 hours");
    // No Chrome for Testing anywhere.
    expect(r.log).not.toContain("chrome-for-testing");
    expect(readdirSync(pc.browser())).toEqual([`agent-browser-${AGENT_BROWSER_VERSION}`]);
    expect(existsSync(pc.at("opt/agentes-runner.mjs"))).toBe(true);

    // Again, with Chrome there: nothing of it is installed or set again, whoever installed it.
    rmSync(pc.at("systemd/agentes-chrome-update.timer"));
    const again = pc.run();
    expect(again.status).toBe(0);
    expect(again.log.split("google-chrome-stable").length).toBe(2);
    expect(again.out).toContain("Google Chrome 156.0.8078.79, updated by this computer's own updates");
    expect(existsSync(pc.at("systemd/agentes-chrome-update.timer"))).toBe(false);
  },
  30_000,
);

test.skipIf(process.platform === "win32")(
  "install.sh --system --no-browser: a machine too small for browsers gets the runner with no Chrome or agent-browser",
  () => {
    const pc = rootX64();
    const r = pc.run(pc.script, ["--no-browser", "--no-start"]);
    expect(r.status).toBe(0);
    expect(r.log).not.toContain("google-chrome-stable");
    expect(r.log).not.toContain(GOOGLE_APT.key);
    expect(existsSync(pc.at("systemd/agentes-chrome-update.timer"))).toBe(false);
    expect(existsSync(pc.browser(`agent-browser-${AGENT_BROWSER_VERSION}`))).toBe(false);
    expect(r.log).toContain("service install --system --no-start");
    expect(existsSync(pc.at("opt/agentes-runner.mjs"))).toBe(true);
    // No room for the agents' screens either: none installed, and their tool off so the runner installs none later.
    expect(r.log).not.toContain("tigervnc");
    expect(r.log).toContain(" tools disable desktop\n");
    // Asked for by name, in either order, they are installed.
    const both = rootX64().run(undefined, ["--desktop", "--no-browser", "--no-start"]);
    expect(both.status).toBe(0);
    expect(both.log).toContain("tigervnc-standalone-server");
    expect(both.log).not.toContain("google-chrome-stable");
    // Without --system it is refused.
    const alone = pc.install(pc.script, ["--no-browser"]);
    expect(alone.status).not.toBe(0);
    expect(alone.out).toContain("--no-browser");
  },
  30_000,
);

test.skipIf(process.platform === "win32")(
  "install.sh --system: a key that isn't Google's stops the install; apt failing only says so, and the install goes on",
  () => {
    const forged = rootX64({ fingerprint: "0".repeat(40) });
    const r = forged.run();
    expect(r.status).toBe(1);
    expect(r.err.trimEnd().split("\n").pop()).toBe(
      "■  Google's apt key didn't match its fingerprint, so Google Chrome was not installed",
    );
    expect(existsSync(forged.at("keyrings/google-chrome.gpg"))).toBe(false);
    expect(existsSync(forged.at("apt/sources.list.d/google-chrome.sources"))).toBe(false);
    expect(r.log).not.toContain("google-chrome-stable");
    expect(existsSync(forged.at("opt/agentes-runner.mjs"))).toBe(false);

    const failing = rootX64({ aptFails: "google-chrome-stable" });
    const r2 = failing.run();
    expect(r2.status).toBe(0);
    expect(r2.out).toContain("Installing Google Chrome failed: run this installer again.");
    expect(existsSync(failing.chrome)).toBe(false);
    expect(existsSync(failing.at("opt/agentes-runner.mjs"))).toBe(true);
    expect(r2.log).toContain("service install --system --no-start");

    // No apt: the person installs Chrome, told so.
    const noApt = rootX64();
    rmSync(path.join(noApt.fake, "apt-get"));
    const r3 = noApt.run();
    expect(r3.status).toBe(0);
    expect(r3.out).toContain("The agents' browser needs Google Chrome: install it (google.com/chrome)");
  },
  30_000,
);

test.skipIf(process.platform === "win32")(
  "install.sh --system: older agent-browsers go but the last one; Chrome for Testing goes once the runner restarted",
  () => {
    const pc = rootX64();
    const day = 86_400;
    const old = (name: string, daysAgo: number, dir = true) => {
      const p = pc.browser(name);
      if (dir) mkdirSync(path.join(p, "chrome-linux64"), { recursive: true });
      else writeFileSync(p, "old", { mode: 0o755 });
      const t = Date.now() / 1000 - daysAgo * day;
      utimesSync(p, t, t);
    };
    mkdirSync(pc.browser(), { recursive: true });
    old("agent-browser-0.37.0", 2, false);
    old("agent-browser-0.38.0", 1, false);
    old("chrome-156.0.8078.80", 1);
    old(".chrome-157.0.1.new", 1);
    old(".agent-browser-0.38.0.download", 1, false);
    // Not restarted (--no-start): the running runner may still use Chrome for Testing, so it stays.
    expect(pc.run().status).toBe(0);
    expect(readdirSync(pc.browser()).sort()).toEqual([
      ".chrome-157.0.1.new",
      "agent-browser-0.38.0",
      `agent-browser-${AGENT_BROWSER_VERSION}`,
      "chrome-156.0.8078.80",
    ]);
    // Restarted on Google Chrome: Chrome for Testing goes.
    const started = pc.run(pc.script, []);
    expect(started.status).toBe(0);
    expect(started.log).toContain("service install --system\n");
    expect(readdirSync(pc.browser()).sort()).toEqual([
      "agent-browser-0.38.0",
      `agent-browser-${AGENT_BROWSER_VERSION}`,
    ]);
  },
  30_000,
);

test.skipIf(process.platform === "win32")(
  "install.sh --system: an agent-browser download that isn't the pinned one stops the install; one that fails doesn't",
  () => {
    const ab = rootX64();
    const refused = ab.run(ab.script.replace(sha256(FAKE_AB), "0".repeat(64)));
    expect(refused.status).toBe(1);
    expect(refused.err.trimEnd().split("\n").pop()).toBe(
      "■  the agent-browser download didn't match its checksum, so it was not installed",
    );
    expect(readdirSync(ab.browser())).toEqual([]);
    expect(existsSync(ab.at("opt/agentes-runner.mjs"))).toBe(false);

    const pc = rootX64();
    const curl = path.join(pc.fake, "curl");
    const logged = 'echo "curl $url" >> "$LOG"\n';
    writeFileSync(
      curl,
      readFileSync(curl, "utf8").replace(
        logged,
        () => `${logged}case "$url" in *agent-browser-linux-x64) exit 22 ;; esac\n`,
      ),
    );
    const r = pc.run();
    expect(r.status).toBe(0);
    expect(r.out).toContain("failed: each agent installs what's missing at its browser's first use");
    expect(readdirSync(pc.browser())).toEqual([]);
    expect(existsSync(pc.at("opt/agentes-runner.mjs"))).toBe(true);
  },
  30_000,
);

/** Root on arm64 Linux (Debian): Google's repository has Chrome for it too. */
function rootArm(opts: { aptFails?: string } = {}) {
  const pc = rootX64({ ...opts, arm: true });
  const run = (more: string[] = ["--no-start"]) => pc.run(pc.script, more);
  return { ...pc, run };
}

test.skipIf(process.platform === "win32")(
  "install.sh --system on arm64: its agent-browser, and Google Chrome from Google's repository, never Chromium",
  () => {
    const pc = rootArm();
    const r = pc.run(["--desktop", "--no-start"]);
    expect(r.status).toBe(0);
    // agent-browser's arm64 build, checked against its own SHA-256.
    expect(r.log).toContain(`curl ${agentBrowserUrl("linux-arm64")}\n`);
    expect(readdirSync(pc.at("opt/browser"))).toEqual([`agent-browser-${AGENT_BROWSER_VERSION}`]);
    expect(read(pc.at("apt/sources.list.d/google-chrome.sources"))).toContain("Architectures: arm64\n");
    expect(r.log).toContain(
      "apt-get -qq -o DPkg::Lock::Timeout=600 install -y --no-install-recommends google-chrome-stable\n",
    );
    expect(r.log).not.toContain("chromium");
    expect(r.out).toContain("Google Chrome 156.0.8078.79, upgraded every 6 hours");
    expect(read(pc.at("applications/google-chrome.desktop"))).toContain("NoDisplay=true\n");
  },
  30_000,
);

test("the setup recognizes a server that supports every requirements group", () => {
  const missing = checkRequirements({ mac: false, arch: "x64", simple: false, exists: () => false });
  expect(installSteps(installScript("https://agentes.test"), missing)).toEqual({
    packages: [],
    requirements: [...REQUIREMENTS],
  });
});

test.skipIf(process.platform === "win32")(
  "--requirements: Linux on ARM gets Google Chrome, the screens' packages, Claude Code and Codex in its PATH",
  () => {
    const pc = rootArm();
    const fake = (name: string, text: string) => writeFileSync(path.join(pc.fake, name), text, { mode: 0o755 });
    for (const tool of ["tar", "gzip", "readlink", "bash", "ln", "mktemp", "rm", "cp"]) {
      const real = Bun.which(tool);
      if (real && !existsSync(path.join(pc.sys, tool))) symlinkSync(real, path.join(pc.sys, tool));
    }
    // Codex's release: its whole package for this processor (the CLI and the helpers it starts), and the sums.
    const release = path.join(pc.home, "codex-release");
    mkdirSync(path.join(release, "bin"), { recursive: true });
    writeFileSync(path.join(release, "bin/codex"), '#!/bin/sh\necho "codex-cli 0.167.0"\n', { mode: 0o755 });
    writeFileSync(path.join(release, "bin/codex-code-mode-host"), "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(path.join(release, "codex-package.json"), '{"layoutVersion":1,"entrypoint":"bin/codex"}\n');
    const tarball = path.join(pc.home, "codex.tar.gz");
    spawnSync("tar", ["-czf", tarball, "-C", release, "bin", "codex-package.json"]);
    const sums = path.join(pc.home, "codex-sums");
    const sha = createHash("sha256").update(readFileSync(tarball)).digest("hex");
    const goodSums =
      `${"0".repeat(64)}  codex-package-x86_64-unknown-linux-musl.tar.gz\n` +
      `${sha}  codex-package-aarch64-unknown-linux-musl.tar.gz\n`;
    writeFileSync(sums, goodSums);
    fake(
      "curl",
      `#!/bin/sh
while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift 2 ;; -*) shift ;; *) url=$1; shift ;; esac; done
echo "curl $url" >> "$LOG"
case "$url" in
  https://claude.ai/install.sh) printf '%s\\n' 'mkdir -p "$HOME/.local/share" "$HOME/.local/bin"' \\
    'printf "#!/bin/sh\\\\necho 2.1.319 \\\\(Claude Code\\\\)\\\\n" > "$HOME/.local/share/claude-2.1.319"' \\
    'chmod 755 "$HOME/.local/share/claude-2.1.319"' 'ln -s "$HOME/.local/share/claude-2.1.319" "$HOME/.local/bin/claude"' \\
    'echo "claude install as $CLAUDE_INSTALL_ALLOW_SUDO" >> "$LOG"' > "$out" ;;
  *codex-package-aarch64-unknown-linux-musl.tar.gz) cp '${tarball}' "$out" ;;
  *codex-package_SHA256SUMS) cp '${sums}' "$out" ;;
  *) printf '#!/usr/bin/env node\\n' > "$out" ;;
esac
`,
    );
    const script = `umask 077\n${pc.script}`;
    mkdirSync(pc.at("bin"), { recursive: true });
    const r = pc.install(script, ["--requirements", "browser,desktop,claude,codex"]);
    expect(r.status).toBe(0);
    // Google's own Chrome for arm64, never the distribution's Chromium.
    expect(r.log).toContain("install -y --no-install-recommends google-chrome-stable\n");
    expect(r.log).not.toContain("chromium");
    expect(r.out).toContain("Google Chrome 156.0.8078.79, upgraded every 6 hours");
    // The screens' packages alone: --system's isolation isn't installed.
    expect(r.log).toContain("install -y --no-install-recommends tigervnc-standalone-server");
    expect(r.log).not.toContain("nftables");
    expect(r.out).toContain("The packages for the agents' screens");
    // Claude Code: Anthropic's installer in a home thrown away, its binary copied to the agents' PATH.
    expect(r.log).toContain("curl https://claude.ai/install.sh\n");
    expect(r.log).toContain("claude install as 1\n");
    expect(lstatSync(pc.at("bin/claude")).isFile()).toBe(true);
    expect(r.out).toContain(`Claude Code 2.1.319, in ${pc.at("bin/claude")}`);
    // Codex: the latest release's whole package for this processor, checked against its sums, unpacked in lib/codex
    // beside the agents' PATH and linked there; code mode's helper is in it, beside the CLI the link leads to.
    expect(r.log).toContain(
      "curl https://github.com/openai/codex/releases/latest/download/codex-package-aarch64-unknown-linux-musl.tar.gz\n",
    );
    expect(r.log).toContain("curl https://github.com/openai/codex/releases/latest/download/codex-package_SHA256SUMS\n");
    expect(readlinkSync(pc.at("bin/codex"))).toBe(pc.at("lib/codex/bin/codex"));
    expect(statSync(pc.at("lib/codex")).mode & 0o777).toBe(0o755);
    expect(statSync(pc.at("lib/codex/bin/codex-code-mode-host")).mode & 0o777).toBe(0o755);
    expect(existsSync(pc.at("lib/codex/codex-package.json"))).toBe(true);
    expect(existsSync(pc.at("bin/codex-code-mode-host"))).toBe(false);
    expect(readdirSync(pc.at("lib"))).toEqual(["codex"]);
    expect(r.out).toContain(`Codex 0.167.0, in ${pc.at("bin/codex")}`);
    // Nothing of the runner: it stops there.
    expect(r.log).not.toContain("agentes-runner.mjs");

    // Again: all there, nothing installed.
    const again = pc.install(script, ["--requirements", "browser,claude,codex"]);
    expect(again.status).toBe(0);
    expect(again.log.split("install -y --no-install-recommends google-chrome-stable").length).toBe(2);
    expect(again.log.split("codex-package-aarch64").length).toBe(2);
    expect(again.out).toContain("Google Chrome 156.0.8078.79, updated by this computer's own updates");
    expect(again.out).toContain("Claude Code 2.1.319\n");
    expect(again.out).toContain("Codex 0.167.0\n");

    // A lone Codex binary, as this installed before, can't run code mode: installed again, whole.
    const lone = () => {
      rmSync(pc.at("bin/codex"));
      rmSync(pc.at("lib/codex"), { recursive: true, force: true });
      writeFileSync(pc.at("bin/codex"), '#!/bin/sh\necho "codex-cli 0.160.0"\n', { mode: 0o755 });
    };
    lone();
    const repaired = pc.install(script, ["--requirements", "codex"]);
    expect(repaired.status).toBe(0);
    expect(repaired.out).toContain("Installing Codex again, whole: it lacked the helpers it starts");
    expect(repaired.out).toContain(`Codex 0.167.0, in ${pc.at("bin/codex")}`);
    expect(readlinkSync(pc.at("bin/codex"))).toBe(pc.at("lib/codex/bin/codex"));
    expect(repaired.log.split("codex-package-aarch64").length).toBe(3);

    // One with the helper beside it (put there by hand) is whole: kept.
    lone();
    writeFileSync(pc.at("bin/codex-code-mode-host"), "#!/bin/sh\n", { mode: 0o755 });
    const byHand = pc.install(script, ["--requirements", "codex"]);
    expect(byHand.out).toContain("Codex 0.160.0\n");
    expect(lstatSync(pc.at("bin/codex")).isFile()).toBe(true);
    expect(byHand.log.split("codex-package-aarch64").length).toBe(3);
    rmSync(pc.at("bin/codex-code-mode-host"));

    // A link managed by this installer also needs its helper.
    rmSync(pc.at("bin/codex"));
    expect(pc.install(script, ["--requirements", "codex"]).status).toBe(0);
    rmSync(pc.at("lib/codex/bin/codex-code-mode-host"));
    const partial = pc.install(script, ["--requirements", "codex"]);
    expect(partial.status).toBe(0);
    expect(partial.out).toContain("Installing Codex again, whole");
    expect(existsSync(pc.at("lib/codex/bin/codex-code-mode-host"))).toBe(true);

    // One that is there but doesn't start is installed again, whatever it printed.
    for (const [id, name, version] of [
      ["claude", "Claude Code", "2.1.319"],
      ["codex", "Codex", "0.167.0"],
    ] as const) {
      const where = pc.at(`bin/${id}`);
      for (const dead of ["#!/bin/sh\necho 9.9.9\nexit 1\n", "\u007fELF damaged", "#!/bin/sh\n"]) {
        writeFileSync(realpathSync(where), dead, { mode: 0o755 });
        const mended = pc.install(script, ["--requirements", id]);
        expect(mended.status).toBe(0);
        expect(mended.out).toContain(`Installing ${name} again: the one in ${where} doesn't start`);
        expect(mended.out).toContain(`${name} ${version}, in ${where}`);
        expect(mended.out).not.toContain("9.9.9");
        expect(readFileSync(where, "utf8")).toContain(version);
      }
    }
    lone();

    // A download that doesn't match the release's sums is never installed, and the lone binary stays as it was.
    writeFileSync(sums, goodSums.replace(sha, "f".repeat(64)));
    const tampered = pc.install(script, ["--requirements", "codex"]);
    expect(tampered.status).toBe(REQUIREMENTS_INCOMPLETE);
    expect(tampered.out).toContain("Installing Codex failed: run this again, or install it yourself");
    expect(lstatSync(pc.at("bin/codex")).isFile()).toBe(true);
    expect(readdirSync(pc.at("lib"))).toEqual([]);

    // Even with the right checksum, a build that can't run here must not replace the previous CLI.
    writeFileSync(path.join(release, "bin/codex"), "#!/bin/sh\nexit 127\n");
    spawnSync("tar", ["-czf", tarball, "-C", release, "bin", "codex-package.json"]);
    writeFileSync(sums, goodSums.replace(sha, createHash("sha256").update(readFileSync(tarball)).digest("hex")));
    expect(pc.install(script, ["--requirements", "codex"]).status).toBe(REQUIREMENTS_INCOMPLETE);
    expect(readFileSync(pc.at("bin/codex"), "utf8")).toContain("codex-cli 0.160.0");
    expect(readdirSync(pc.at("lib"))).toEqual([]);
  },
  30_000,
);

test.skipIf(process.platform === "win32")(
  "--requirements on a Mac: a Claude Code that doesn't start is installed again, and the version said is the new one's",
  () => {
    const mac = fakeComputer({}, "Darwin");
    for (const tool of ["bash", "head", "mktemp", "rm"]) {
      const real = Bun.which(tool);
      if (real && !existsSync(path.join(mac.sys, tool))) symlinkSync(real, path.join(mac.sys, tool));
    }
    const claude = path.join(mac.home, ".local/bin/claude");
    mkdirSync(path.dirname(claude), { recursive: true });
    writeFileSync(claude, "#!/bin/sh\necho 9.9.9\nexit 1\n", { mode: 0o755 });
    writeFileSync(
      path.join(mac.fake, "curl"),
      `#!/bin/sh
while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift 2 ;; *) shift ;; esac; done
echo 'printf "#!/bin/sh\\necho 2.1.319\\n" > "$HOME/.local/bin/claude"' > "$out"
`,
      { mode: 0o755 },
    );
    const r = mac.install(installScript("https://agentes.test"), ["--requirements", "claude"]);
    expect(r.out).toContain(`Installing Claude Code again: the one in ${claude} doesn't start`);
    expect(r.out).toContain(`Claude Code 2.1.319, in ${claude}`);
    expect(r.status).toBe(0);
  },
);

test.skipIf(process.platform === "win32")(
  "--requirements tools and desktop-use install only missing Linux packages",
  () => {
    const pc = rootLinux();
    const bin = pc.at("bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(pc.at("bin/node"), "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(pc.at("bin/git"), "#!/bin/sh\n", { mode: 0o700 });
    // Root's git and rg are absent from the agents' PATH.
    for (const name of ["git", "rg"]) writeFileSync(path.join(pc.fake, name), "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(
      path.join(pc.fake, "dpkg-query"),
      `#!/bin/sh
case "$3" in at-spi2-core) echo installed ;; *) [ -f '${bin}'/"$3" ] && echo installed ;; esac
`,
      { mode: 0o755 },
    );
    writeFileSync(
      path.join(pc.fake, "apt-get"),
      `#!/bin/sh
echo "apt-get $*" >> "$LOG"
for pkg in "$@"; do
  case "$pkg" in
    git | python3 | python3-gi | python3-xlib | xdotool | scrot) cmd=$pkg ;;
    ripgrep) cmd=rg ;;
    *) continue ;;
  esac
  printf '#!/bin/sh\\n' > '${bin}'/"$cmd" && chmod 755 '${bin}'/"$cmd"
done
`,
      { mode: 0o755 },
    );
    const args = ["--requirements", "tools,desktop-use"];
    const run = pc.install(pc.script, args);
    expect(run.status).toBe(0);
    expect(run.log).toContain("install -y --no-install-recommends --no-remove git ripgrep python3\n");
    expect(run.log).toContain("install -y --no-install-recommends --no-remove python3-gi python3-xlib xdotool scrot\n");
    expect(run.log).not.toContain("nodejs");
    expect(run.log.match(/Timeout=600 update/g)).toHaveLength(1);
    expect(run.log).not.toContain("tigervnc");
    expect(run.log).not.toContain("agentes-runner");
    expect(pc.install(pc.script, args).log).toBe(run.log);
  },
);

test.skipIf(process.platform === "win32")(
  "--requirements reports every failure, including a CLI that cannot run, and continues with later items",
  () => {
    const pc = rootLinux();
    mkdirSync(pc.at("bin"), { recursive: true });
    writeFileSync(pc.at("bin/claude"), "#!/bin/sh\nexit 127\n", { mode: 0o755 });
    writeFileSync(path.join(pc.fake, "apt-get"), "#!/bin/sh\nexit 100\n", { mode: 0o755 });
    writeFileSync(path.join(pc.fake, "curl"), CURL_404, { mode: 0o755 });
    const r = pc.install(pc.script, ["--requirements", "browser,desktop,claude,codex,tools"]);
    expect(r.status).toBe(REQUIREMENTS_INCOMPLETE);
    expect(r.out).toContain("Installing Google Chrome failed");
    expect(r.out).toContain("Installing the packages for the agents' screens failed");
    expect(r.out).toContain(`Installing Claude Code again: the one in ${pc.at("bin/claude")} doesn't start`);
    expect(r.out).toContain("Installing Claude Code failed");
    expect(readFileSync(pc.at("bin/claude"), "utf8")).toContain("exit 127");
    expect(r.out).toContain("Installing Codex failed");
    expect(r.out).toContain("Installing Git, ripgrep, Python 3 and Node.js failed");
    expect(lastLine(r.err)).toBe("Still missing for the agents: browser desktop claude codex tools");
    expect(failedRequirements(r.err + r.out, [...REQUIREMENTS])).toEqual([
      "browser",
      "desktop",
      "claude",
      "codex",
      "tools",
    ]);
    expect(r.out).not.toContain("Done");
  },
);

test.skipIf(process.platform === "win32")(
  "--requirements checks the programs even after apt exits successfully",
  () => {
    const pc = rootLinux();
    writeFileSync(path.join(pc.fake, "apt-get"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const r = pc.install(pc.script, ["--requirements", "desktop,tools"]);
    expect(r.status).toBe(REQUIREMENTS_INCOMPLETE);
    expect(r.out).toContain("screens still need Xtigervnc");
    expect(r.out).toContain("git ripgrep python3 nodejs");
    expect(lastLine(r.err)).toBe("Still missing for the agents: desktop tools");
    expect(r.out).not.toContain("Done");
  },
);

test.skipIf(process.platform === "win32")("--requirements goes alone, as root, with names it knows", () => {
  const root = rootArm();
  const unknown = root.install(root.script, ["--requirements", "browser,chrome"]);
  expect(unknown.status).toBe(1);
  expect(unknown.out).toContain("--requirements takes browser, desktop, claude, codex, tools, desktop-use: not chrome");
  expect(unknown.log).toBe("");
  const withSystem = root.install(root.script, ["--requirements", "claude", "--system"]);
  expect(withSystem.status).toBe(1);
  expect(withSystem.out).toContain("--requirements goes alone");
  const user = fakeComputer({ bun: fakeBun(RUNNER_BUN_VERSION, true) });
  writeFileSync(path.join(user.fake, "id"), "#!/bin/sh\necho 1001\n", { mode: 0o755 });
  const notRoot = user.install(installScript("https://agentes.test"), ["--requirements", "claude"]);
  expect(notRoot.status).toBe(1);
  expect(notRoot.out).toContain("--requirements installs packages: run it as root");
});

test.skipIf(process.platform === "win32")(
  "this server's computer on Linux, as root: --no-exec passed on; a computer already connected keeps its service",
  () => {
    const rootHost = () => {
      const pc = rootLinux();
      const token = path.join(pc.home, "host-computer-token");
      writeFileSync(token, "t".repeat(64));
      const args = ["--system", "--desktop", "--server", "http://127.0.0.1:3000", "--host-token-file", token];
      return { ...pc, token, run: (more: string[] = []) => pc.install(pc.script, [...args, ...more]) };
    };

    const pc = rootHost();
    const run = pc.run(["--no-exec"]);
    expect(run.status).toBe(0);
    expect(run.log).toContain("service install --system --no-start");
    expect(run.log).toContain(
      `service install --host --server http://127.0.0.1:3000 --token-file ${pc.token} --no-exec\n`,
    );
    expect(pc.run().log).toContain(`service install --host --server http://127.0.0.1:3000 --token-file ${pc.token}\n`);

    // Connected as a computer of its own: the root unit stays that connection's, and nothing is installed.
    const paired = rootHost();
    mkdirSync(paired.at("var"), { recursive: true });
    writeFileSync(path.join(paired.at("var"), "config.json"), '{ "mode": "system", "token": "agm_x" }\n');
    const refused = paired.run();
    expect(refused.status).toBe(1);
    expect(refused.out).toContain("already connected to agentes.chat as a computer");
    expect(refused.log).toBe("");
  },
);

test("service files: systemd unit, launchd plist and the Windows task command", () => {
  const launch = {
    runtime: "/usr/bin/node",
    script: "/home/me/.agentes-runner/agentes-runner.mjs",
    home: "/home/me/.agentes-runner",
  };
  const unit = systemdUnit(launch);
  expect(unit).toContain('ExecStart="/usr/bin/node" "/home/me/.agentes-runner/agentes-runner.mjs" start');
  expect(unit).toContain("Restart=always");
  expect(unit).toContain("RestartSec=5");
  expect(unit).toContain("RestartPreventExitStatus=0 2 3");
  // Restarting the runner (an update) leaves background tasks running.
  expect(unit).toContain("KillMode=process");
  expect(unit).toContain('Environment="AGENTES_RUNNER_HOME=/home/me/.agentes-runner"');
  expect(unit).toContain('Environment="NODE_USE_SYSTEM_CA=1"');
  expect(unit).toContain("Description=agentes.chat runner (connected computer)");
  // The server's own computer as a user unit: the setup's simple mode (ADR 0153 §5).
  expect(systemdUnit(launch, ["host", "--server", "http://127.0.0.1:3000"])).toContain(
    "Description=agentes.chat runner (this server's computer)",
  );
  // The install-time PATH, like the plist: tasks find claude, git, node.
  expect(systemdUnit({ ...launch, path: "/home/me/.local/bin:/usr/bin" })).toContain(
    'Environment="PATH=/home/me/.local/bin:/usr/bin"',
  );

  const plist = launchdPlist({ ...launch, script: "/Users/me/a&b/agentes-runner.mjs" });
  expect(plist).toContain("<string>chat.agentes.runner</string>");
  expect(plist).toContain("<string>/Users/me/a&amp;b/agentes-runner.mjs</string>");
  expect(plist).toContain("<key>RunAtLoad</key>");
  expect(plist).toContain("<key>NODE_USE_SYSTEM_CA</key>\n    <string>1</string>");
  expect(plist).toContain("<key>AbandonProcessGroup</key>\n  <true/>");
  expect(plist).toContain("<string>/home/me/.agentes-runner/runner.log</string>");

  const win = windowsTaskCommand({
    runtime: "C:\\Program Files\\nodejs\\node.exe",
    script: "C:\\Users\\me\\.agentes-runner\\agentes-runner.mjs",
    home: "C:\\Users\\me\\.agentes-runner",
  });
  expect(win.install).toBe(
    'schtasks /Create /TN agentes-runner /SC ONLOGON /RL LIMITED /F /TR "\\"C:\\Program Files\\nodejs\\node.exe\\" \\"C:\\Users\\me\\.agentes-runner\\agentes-runner.mjs\\" start"',
  );
});

test.skipIf(process.platform === "win32")(
  "a connect link baked in: pair --link with no arguments, also in a home already connected; a bad code stops",
  () => {
    const dir = tempDir("install-");
    dirs.push(dir);
    const site = path.join(dir, "site");
    const calls = path.join(dir, "calls");
    mkdirSync(path.join(site, "runner"), { recursive: true });
    writeFileSync(
      path.join(site, "runner", "agentes-runner.mjs"),
      `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(calls)}, process.argv.slice(2).join(" ") + "\\n");\n`,
    );
    const home = path.join(dir, "home");
    mkdirSync(home);
    writeFileSync(path.join(home, "config.json"), '{ "token": "agm_x" }\n');
    const script = installScript(`file://${site}`, { link: "7KQ2-M9XD" });
    expect(script).toContain("LINK='7KQ2-M9XD'");
    const install = (text: string, ...args: string[]) =>
      spawnSync("sh", ["-s", "--", ...args, "--no-service"], {
        input: text,
        env: {
          ...process.env,
          PATH: installerPath(dirs),
          AGENTES_RUNNER_HOME: home,
        },
        encoding: "utf8",
      });
    const run = install(script);
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(readFileSync(calls, "utf8")).toBe(`pair --server file://${site} --link 7KQ2-M9XD\n`);

    const bad = install(installScript(`file://${site}`), "--link", "7KQ2;M9XD");
    expect(bad.status).toBe(1);
    expect(bad.stdout + bad.stderr).toContain("--link takes the code at the end of the link");
    const both = install(script, "--enroll-file", "/run/agentes/enroll-code");
    expect(both.status).toBe(1);
    expect(both.stdout + both.stderr).toContain("use one");
  },
);

test.skipIf(process.platform === "win32")("a used or expired link's installer says so in one line and fails", () => {
  const r = spawnSync("sh", ["-s"], { input: expiredLinkScript(), encoding: "utf8" });
  expect(r.status).toBe(1);
  expect(r.stderr).toBe(`${LINK_EXPIRED}\n`);
  expect(expiredLinkScriptPowerShell()).toBe(
    "Write-Host ('This link expired. Make a new one under Settings ' + [char]0x203a + ' Devices.') -ForegroundColor Red\n",
  );
});

test("the PowerShell installer: the link and server baked in, Bun pinned by SHA-256, a task at sign-in, ASCII only", () => {
  const ps = installScriptPowerShell("https://agentes.test/", { link: "7KQ2-M9XD" });
  // `irm` reads a script without a charset as Latin-1: anything past ASCII would arrive garbled.
  expect([...ps].every((c) => c.charCodeAt(0) < 128)).toBe(true);
  expect(ps).toContain("$Server = 'https://agentes.test'");
  expect(ps).toContain("$Link = '7KQ2-M9XD'");
  expect(ps).toContain(`$BunVersion = '${RUNNER_BUN_VERSION}'`);
  for (const [target, sha] of Object.entries(RUNNER_BUN_WINDOWS_SHA256)) {
    expect(ps).toContain(`$Target = '${target}'; $Sha = '${sha}'`);
    expect(sha).toMatch(/^[0-9a-f]{64}$/);
  }
  expect(ps).toContain("https://github.com/oven-sh/bun/releases/download/bun-v$BunVersion/bun-$Target.zip");
  expect(ps).toContain("Get-FileHash -Algorithm SHA256");
  expect(ps).toContain('"$Server/runner/agentes-runner.mjs"');
  expect(ps).toContain("& $Bun $Bundle pair --server $Server --link $Link");
  expect(ps).toContain("Register-ScheduledTask -TaskName $Task");
  expect(ps).toContain("$Task = 'agentes-runner'");
  // The task's account is the signed-in token's (a workgroup computer's USERDOMAIN can name no account), and a
  // refused task reaches the Startup-folder fallback (the module doesn't see the function's ErrorActionPreference).
  expect(ps).toContain("$Me = [Security.Principal.WindowsIdentity]::GetCurrent().Name");
  expect(ps).not.toContain("$env:USERDOMAIN");
  expect(ps).toMatch(/Register-ScheduledTask [^\n]*-ErrorAction Stop/);
  expect(ps).toContain("[Environment]::GetFolderPath('Startup')");
  // Everything runs from the last line, and nothing exits the window `iex` runs in.
  expect(ps.trimEnd().split("\n").at(-1)).toBe(
    'try { Install-AgentesRunner } catch { Write-Host "$([char]0x25A0)  $($_.Exception.Message)" -ForegroundColor Red }',
  );
  expect(ps).not.toMatch(/^\s*exit\b/m);
  expect(ps.split("{").length).toBe(ps.split("}").length);
  // A value with a quote stays one PowerShell string.
  expect(installScriptPowerShell("https://o'neil.test", { link: "AB12-CD34" })).toContain(
    "$Server = 'https://o''neil.test'",
  );
});

test.skipIf(process.platform === "win32")("the shell installer ends with how long it took: 52s, 1m 04s", () => {
  const doneIn = /^done_in\(\) \{[\s\S]*?^\}$/m.exec(installScript("https://x.test"))?.[0];
  expect(doneIn).toBeDefined();
  for (const [ago, says] of [
    [52, /^Done in 5[23]s\n$/],
    [64, /^Done in 1m 0[45]s\n$/],
  ] as const) {
    const run = `${TERM_SH}\n${doneIn}\nt_init 1\nT_START=$(($(date +%s) - ${ago}))\ndone_in\n`;
    expect(spawnSync("/bin/sh", ["-c", run], { encoding: "utf8" }).stdout).toMatch(says);
  }
});

const PWSH = Bun.which("pwsh");

/**
 * Reads the installer with PowerShell's own parser and says what it uses: parse errors, syntax newer than Windows
 * PowerShell 5.1 (`&&`, `? :`, `??`, `?.`), each command with its named parameters and whether this PowerShell knows
 * them (Get-Command), the .NET types, the environment variables, and the special folders it asks Windows for.
 */
const PS_ANALYZER = `param([string]$File)
$tokens = $null; $errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($File, [ref]$tokens, [ref]$errors)
$all = @($ast.FindAll({ $true }, $true))
$defined = @($all | Where-Object { $_ -is [System.Management.Automation.Language.FunctionDefinitionAst] } | ForEach-Object { $_.Name })
$newer = @($all | ForEach-Object {
  $n = $_.GetType().Name
  if ($n -eq 'PipelineChainAst' -or $n -eq 'TernaryExpressionAst') { $n }
  elseif ($_ -is [System.Management.Automation.Language.BinaryExpressionAst] -and "$($_.Operator)" -like 'QuestionQuestion*') { 'NullCoalescing' }
  elseif ($_ -is [System.Management.Automation.Language.MemberExpressionAst] -and $_.NullConditional) { 'NullConditional' }
})
$commands = @($all | Where-Object { $_ -is [System.Management.Automation.Language.CommandAst] } | ForEach-Object {
  $name = $_.GetCommandName()
  if ($name -and $defined -notcontains $name) {
    $params = @($_.CommandElements | Where-Object { $_ -is [System.Management.Automation.Language.CommandParameterAst] } | ForEach-Object { $_.ParameterName })
    $known = Get-Command $name -ErrorAction SilentlyContinue
    $unknown = @()
    if ($known) {
      $names = @($known.Parameters.Values | ForEach-Object { $_.Name; $_.Aliases })
      $unknown = @($params | Where-Object { $names -notcontains $_ })
    }
    [pscustomobject]@{ name = $name; params = $params; here = [bool]$known; unknown = $unknown }
  }
})
$types = @($all | Where-Object { $_ -is [System.Management.Automation.Language.TypeExpressionAst] -or $_ -is [System.Management.Automation.Language.TypeConstraintAst] } | ForEach-Object { $_.TypeName.FullName } | Sort-Object -Unique)
$unresolved = @($types | Where-Object { -not ($_ -as [type]) })
$envs = @($all | Where-Object { $_ -is [System.Management.Automation.Language.VariableExpressionAst] -and $_.VariablePath.DriveName -eq 'env' } | ForEach-Object { $_.VariablePath.UserPath.Substring(4) } | Sort-Object -Unique)
$folders = @($all | Where-Object { $_ -is [System.Management.Automation.Language.InvokeMemberExpressionAst] -and "$($_.Member)" -eq 'GetFolderPath' } | ForEach-Object {
  $arg = $_.Arguments[0].Value
  [pscustomobject]@{ name = $arg; known = [Enum]::IsDefined([Environment+SpecialFolder], $arg) }
})
[pscustomobject]@{ errors = @($errors | ForEach-Object { $_.Message }); newer = $newer; commands = $commands; types = $types; unresolved = $unresolved; envs = $envs; folders = $folders } | ConvertTo-Json -Depth 6 -Compress
`;

/**
 * What the installer may call on Windows 10 and 11 as they ship (Windows PowerShell 5.1): its cmdlets, with the named
 * parameters each takes. The ScheduledTasks module's are there since Windows 8; the rest are PowerShell's own, so
 * where this PowerShell has them too their parameters are also checked against it.
 */
const WINDOWS_CMDLETS: Record<string, string[] | "builtin"> = {
  "Write-Host": "builtin",
  "Join-Path": "builtin",
  "Test-Path": "builtin",
  "Get-Content": "builtin",
  "Set-Content": "builtin",
  "New-Item": "builtin",
  "Copy-Item": "builtin",
  "Move-Item": "builtin",
  "Remove-Item": "builtin",
  "Out-Null": "builtin",
  "Get-Date": "builtin",
  "Invoke-WebRequest": "builtin",
  "Get-FileHash": "builtin",
  "Expand-Archive": "builtin",
  "ConvertFrom-Json": "builtin",
  "Stop-Process": "builtin",
  "Start-Process": "builtin",
  "New-TimeSpan": "builtin",
  "New-ScheduledTaskAction": ["Execute", "Argument", "WorkingDirectory", "Id"],
  "New-ScheduledTaskTrigger": ["AtLogOn", "AtStartup", "User", "Once", "At", "Daily", "Weekly", "RandomDelay"],
  "New-ScheduledTaskPrincipal": ["UserId", "LogonType", "RunLevel", "GroupId", "Id"],
  "New-ScheduledTaskSettingsSet": [
    "AllowStartIfOnBatteries",
    "DontStopIfGoingOnBatteries",
    "StartWhenAvailable",
    "ExecutionTimeLimit",
    "RestartCount",
    "RestartInterval",
    "Hidden",
    "MultipleInstances",
  ],
  "Register-ScheduledTask": [
    "TaskName",
    "TaskPath",
    "Action",
    "Trigger",
    "Principal",
    "Settings",
    "Force",
    "Description",
    "ErrorAction",
  ],
  "Start-ScheduledTask": ["TaskName", "TaskPath"],
};
/** Variables Windows sets for every signed-in user, and the installer's own. */
const WINDOWS_ENV = ["PROCESSOR_ARCHITECTURE", "PROCESSOR_ARCHITEW6432", "USERPROFILE"];
const OWN_ENV = ["AGENTES_RUNNER_HOME", "AGENTES_FRAME", "NODE_USE_SYSTEM_CA"];
/** .NET Framework 4.x types (what Windows PowerShell 5.1 runs on) the installer uses. */
const FRAMEWORK_TYPES = [
  "Net.ServicePointManager",
  "Net.SecurityProtocolType",
  "IO.Path",
  "guid",
  "Environment",
  "Security.Principal.WindowsIdentity",
];
const PS_PRIMITIVES = ["char", "string", "int", "math", "TimeSpan"];

test.skipIf(!PWSH)(
  "the PowerShell installer parses as PowerShell 5.1 and calls only what Windows has, as it has it",
  () => {
    const dir = tempDir("ps-");
    dirs.push(dir);
    const file = path.join(dir, "install.ps1");
    writeFileSync(file, installScriptPowerShell("https://agentes.test", { link: "7KQ2-M9XD" }));
    writeFileSync(path.join(dir, "analyze.ps1"), PS_ANALYZER);
    const run = spawnSync(
      PWSH as string,
      ["-NoProfile", "-NonInteractive", "-File", path.join(dir, "analyze.ps1"), file],
      {
        encoding: "utf8",
      },
    );
    expect(run.stderr).toBe("");
    const found = JSON.parse(run.stdout) as {
      errors: string[];
      newer: string[];
      commands: { name: string; params: string[]; here: boolean; unknown: string[] }[];
      types: string[];
      unresolved: string[];
      envs: string[];
      folders: { name: string; known: boolean }[];
    };
    expect(found.errors).toEqual([]);
    expect(found.newer).toEqual([]);
    for (const c of found.commands) {
      const allowed = WINDOWS_CMDLETS[c.name];
      expect({ command: c.name, onWindows: allowed !== undefined }).toEqual({ command: c.name, onWindows: true });
      if (allowed === "builtin") {
        expect({ command: c.name, here: c.here, unknown: c.unknown }).toEqual({
          command: c.name,
          here: true,
          unknown: [],
        });
      } else if (allowed) {
        expect({ command: c.name, unknown: c.params.filter((p) => !allowed.includes(p)) }).toEqual({
          command: c.name,
          unknown: [],
        });
      }
    }
    // Every scheduled-task cmdlet it needs is called (the Startup folder is the way out when they refuse).
    expect(new Set(found.commands.map((c) => c.name))).toContain("Register-ScheduledTask");
    expect(found.types.filter((t) => !FRAMEWORK_TYPES.includes(t) && !PS_PRIMITIVES.includes(t))).toEqual([]);
    expect(found.unresolved).toEqual([]);
    expect(found.envs.filter((e) => !WINDOWS_ENV.includes(e) && !OWN_ENV.includes(e))).toEqual([]);
    expect(found.folders).toEqual([{ name: "Startup", known: true }]);

    // The end line's time, run as the installer writes it.
    const took = installScriptPowerShell("https://agentes.test", { link: "7KQ2-M9XD" })
      .split("\n")
      .find((l) => l.trim().startsWith("$Took = "));
    for (const [seconds, says] of [
      [21, "21s"],
      [64, "1m 04s"],
    ] as const) {
      const r = spawnSync(
        PWSH as string,
        ["-NoProfile", "-NonInteractive", "-Command", `$S = ${seconds}\n${took}\n$Took`],
        {
          encoding: "utf8",
        },
      );
      expect(r.stdout.trim()).toBe(says);
    }
  },
  60_000,
);
