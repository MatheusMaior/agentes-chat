import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DESKTOP_PROGRAMS, TOOLS_SUPPORT } from "../src/programs";

const CLI = join(import.meta.dir, "../src/cli.ts");

/** The setup as inside the app image (no Docker to drive), in an empty folder, its answers piped in. */
async function setup(args: string[], answers: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "agentes-setup-"));
  try {
    const script = `const { main } = await import(${JSON.stringify(CLI)});
process.exitCode = await main(${JSON.stringify(args)}, { image: true });`;
    const child = Bun.spawn([process.execPath, "-e", script], {
      cwd: dir,
      env: { PATH: process.env.PATH ?? "", HOME: dir, NO_COLOR: "1" },
      stdin: new Blob([answers.map((a) => `${a}\n`).join("")]),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { out: out + err, code, written: readdirSync(dir) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a secret answer piped to the setup leaves only marks in its output", async () => {
  // The second answer is no choice at all: the setup stops there, before it writes anything.
  const { out, code, written } = await setup(["--network", "tailscale"], ["tskey-auth-EXAMPLE00000000", "9"]);
  expect(out).toContain("Paste the auth key");
  expect(out).toContain("▪▪▪▪▪▪▪▪");
  expect(out).not.toContain("tskey-auth-E");
  expect(out).not.toContain("EXAMPLE");
  expect(code).toBe(1);
  expect(written).not.toContain(".env");
}, 60_000);

test.skipIf(process.platform !== "linux")(
  "a Linux setup catches an old installer's false success, connects, and repairs only what was missing",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentes-vps-"));
    try {
      // Only these commands exist on this VPS. All installer writes stay under the child's working directory.
      const stub = (name: string, body: string) =>
        writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      for (const tool of ["env", "sh", "chmod"]) symlinkSync(Bun.which(tool) as string, join(dir, tool));
      stub(
        "docker",
        `case "$1 $2" in
        "version --format") echo 27.0.0 ;;
        "compose version") echo 2.27.0 ;;
        "compose exec") echo '{"health":{"status":"ok","version":"1.0.0"},"firstRun":false}' ;;
        "compose up") ;;
        *) exit 1 ;;
      esac`,
      );
      stub("systemctl", "echo +BPF_FRAMEWORK");
      stub("journalctl", "echo 'now serving 1 organization'");
      stub("dpkg-query", '[ -f "usr/bin/$3" ] && printf installed');
      stub(
        "apt-get",
        `echo "$*" >> apt.log
        for pkg in "$@"; do
          case "$pkg" in
            nodejs) cmd=node ;;
            ripgrep) cmd=rg ;;
            git|python3|xdotool|scrot|python3-gi|python3-xlib|at-spi2-core) cmd=$pkg ;;
            *) continue ;;
          esac
          : > "usr/bin/$cmd" && chmod 755 "usr/bin/$cmd"
        done`,
      );
      for (const path of [
        "usr/bin",
        "etc/systemd/system",
        "opt/agentes-runner",
        "opt/google/chrome",
        "run/systemd/system",
      ])
        mkdirSync(join(dir, path), { recursive: true });
      writeFileSync(join(dir, "docker-compose.yml"), "services: {}\n");
      // What GitHub answers about the releases: nothing usable until the test says so.
      let releases = "bundle";
      const run = async (installer: string, ...flags: string[]) => {
        // Only the child sees the simulated uid, system files, runner and local app.
        const script = `import { mock } from "bun:test";
          import * as childProcess from "node:child_process";
          import * as fs from "node:fs";
          const local = {...fs}, { spawnSync } = childProcess;
          const at = path => path.startsWith("/") && !path.startsWith(process.cwd()) ? process.cwd()+path : path;
          mock.module("node:fs", () => ({
            ...local, ...Object.fromEntries(["existsSync", "readFileSync", "statSync", "readlinkSync"].map(name =>
              [name, (path, ...args) => local[name](at(path), ...args)]))
          }));
          mock.module("node:child_process", () => ({
            ...childProcess, spawnSync: (file, ...args) => spawnSync(at(file), ...args)
          }));
          process.getuid = () => 0;
          globalThis.fetch = async url => new Response(
            url.endsWith("install.sh") ? ${JSON.stringify(installer)}
              : url.startsWith("https://api.github.com/") ? ${JSON.stringify(releases)} : "bundle");
          const {main} = await import(${JSON.stringify(CLI)});
          process.exitCode = await main(["--network","local","--email","skip","--telemetry","off","--json",...${JSON.stringify(flags)}]);`;
        const child = Bun.spawn([process.execPath, "-e", script], {
          cwd: dir,
          env: { HOME: dir, PATH: dir, NO_COLOR: "1" },
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        });
        const [out, err, code] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ]);
        return { code, err, result: JSON.parse(out) };
      };

      // A program that starts: it says its version.
      const starts = "printf '#!/bin/sh\\necho 1.0.0\\n'";
      const old = `echo "$1 $2" >> calls
        if [ "$1" = --requirements ]; then
          ${starts} > usr/bin/claude && chmod 755 usr/bin/claude
          echo Done
        else
          printf bundle > opt/agentes-runner/agentes-runner.mjs
          echo 'ExecStart=agentes-runner host' > etc/systemd/system/agentes-runner.service
          for f in opt/google/chrome/chrome usr/bin/Xtigervnc usr/bin/xfce4-session; do
            : > "$f" && chmod 755 "$f"
          done
        fi`;
      const plan = await run(old, "--computer", "yes", "--dry-run");
      expect(plan.result).toMatchObject({ dryRun: true, requirements: ["claude", "codex", "tools", "desktop-use"] });
      expect(readdirSync(dir)).not.toContain("calls");
      expect(readdirSync(dir)).not.toContain("apt.log");
      expect(readdirSync(dir)).not.toContain(".env");
      const partial = await run(old, "--computer", "yes");
      expect(partial.result).toMatchObject({
        ok: false,
        check: "computer.requirements",
        url: "http://localhost:3000",
        missingRequirements: ["desktop", "codex"],
      });
      expect(partial.code).toBe(1);
      expect(partial.err).toContain("TigerVNC and XFCE, Codex");
      expect(partial.err).not.toEndWith("Done\n");
      expect(partial.result.fix).toContain("--requirements desktop,codex");
      const read = (name: string) => readFileSync(join(dir, name), "utf8");
      expect(read("calls")).toBe("--requirements claude,codex\n--system --desktop\n");
      expect(read("apt.log")).toContain(
        "git ripgrep python3 nodejs python3-gi python3-xlib xdotool scrot at-spi2-core",
      );
      const token = read("host-computer-token");
      const repair = `${TOOLS_SUPPORT}
        echo "$1 $2" >> calls
        for cmd in codex ${DESKTOP_PROGRAMS.map(([cmd]) => cmd).join(" ")}; do
          ${starts} > "usr/bin/$cmd" && chmod 755 "usr/bin/$cmd"
        done`;
      expect((await run(repair, "--requirements", "none")).code).toBe(0);
      expect(read("calls")).toBe("--requirements claude,codex\n--system --desktop\n");
      const fixed = await run(repair);
      expect(fixed.code).toBe(0);
      expect(fixed.result).toMatchObject({ ok: true, computer: "on", requirements: ["desktop", "codex"] });
      expect((await run(repair)).result.requirements).toEqual([]);
      expect(read("calls")).toBe("--requirements claude,codex\n--system --desktop\n--requirements desktop,codex\n");
      expect(read("host-computer-token")).toBe(token);
      // A Claude Code that is there but doesn't start is missing. An older server's installer leaves it there, so what
      // to do says to delete it: running the setup again alone would end the same way.
      writeFileSync(join(dir, "usr/bin/claude"), "#!/bin/sh\nexit 1\n");
      const kept = await run(`${TOOLS_SUPPORT}
        echo Done`);
      expect(kept.code).toBe(1);
      expect(kept.result).toMatchObject({ ok: false, missingRequirements: ["claude"] });
      expect(kept.result.fix).toBe(
        "agentes.chat is up. Delete what doesn't start (rm /usr/bin/claude), then run the setup again in this folder with --requirements claude.",
      );
      expect(kept.result).not.toHaveProperty("newerVersion");
      // A current one replaces it. With a newer release out, the end says so, and nothing is upgraded.
      releases = JSON.stringify([{ tag_name: "v1.1.0", draft: false, prerelease: false }]);
      const mended = await run(`${TOOLS_SUPPORT}
        ${starts} > usr/bin/claude`);
      expect(mended.code).toBe(0);
      expect(mended.result).toMatchObject({ ok: true, requirements: ["claude"], newerVersion: "1.1.0" });
      expect(mended.result.nextSteps.at(-1)).toContain(
        "agentes.chat 1.1.0 is out, and this server runs 1.0.0. To upgrade, run this here, then this setup again",
      );
      expect(mended.err).toContain("agentes-chat/v1.1.0/docker-compose.yml && docker compose pull");
      expect(read("docker-compose.yml")).toBe("services: {}\n");
      // A current server reports a failed --version even if there's an executable on disk.
      rmSync(join(dir, "usr/bin/claude"));
      const failed = await run(`${TOOLS_SUPPORT}
        : > usr/bin/claude && chmod 755 usr/bin/claude
        echo 'Still missing for the agents: claude' >&2
        exit 3`);
      expect(failed.code).toBe(1);
      expect(failed.result).toMatchObject({ ok: false, missingRequirements: ["claude"], url: "http://localhost:3000" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  60_000,
);
