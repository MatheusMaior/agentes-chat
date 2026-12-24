import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DELETE_BRANCHES_POINTER } from "@agenteschat/adapters/command-policy";
import { OutputBuffer, runCommand, shellCommand } from "../../runner/exec";
import { windowsPython } from "../../runner/executors";
import { handleRequest } from "../../runner/handlers";
import { errorCode, gitRepo, hasGit, removeDirs, tempDir } from "./helpers";

const dirs: string[] = [];
afterEach(() => removeDirs(dirs));

const posix = process.platform !== "win32";

test("on Windows run_code uses setup's Python, even behind the Store shortcuts, without rewriting shell commands", () => {
  const store = "C:\\Users\\test\\AppData\\Local\\Microsoft\\WindowsApps";
  const dir = "C:\\Program Files\\Python313";
  const python = `${dir}\\python.exe`;
  const find = () => windowsPython(`${store};.;${dir}`, (file) => file.startsWith(store) || file === python);
  expect(windowsPython(`${store};.`, () => true)).toBeNull();
  expect(find()).toBe(python);
  expect(windowsPython(`${store};${dir}`, () => true)).toBe(`${dir}\\python3.exe`);
  for (const script of [".agentes/run-12.py", "../../.agentes/run-34.py"]) {
    const command = `python3 ${script}`;
    expect(shellCommand(command, "win32", find)).toEqual({ file: python, args: [script], verbatim: false });
    expect(shellCommand(command, "linux", find).file).toBe("/bin/sh");
    expect(shellCommand(command, "win32", () => null).verbatim).toBe(true);
  }
  for (const command of ["python3 demo.py", "python3 .agentes/run-1.py & echo done", "python3 -V"]) {
    expect(shellCommand(command, "win32", find).verbatim).toBe(true);
  }
});

test("OutputBuffer keeps everything under the limit, head and tail above it", () => {
  const small = new OutputBuffer(10);
  small.push(Buffer.from("12345"));
  small.push(Buffer.from("6789"));
  expect(small.text()).toBe("123456789");

  const big = new OutputBuffer(10);
  big.push(Buffer.from("abcdefgh"));
  big.push(Buffer.from("ijklmnopqrstuvwxyz"));
  expect(big.totalBytes).toBe(26);
  expect(big.text()).toBe("abcde\n[… cut …]\nvwxyz");
});

test.skipIf(!posix)("exec: runs a command in the workspace and reports its output and exit code", async () => {
  const ws = tempDir();
  dirs.push(ws);
  mkdirSync(path.join(ws, "sub"));
  const signal = new AbortController().signal;
  const ok = await runCommand({ command: "echo hi; pwd", cwd: ws, timeoutSeconds: 10, signal });
  expect(ok.exitCode).toBe(0);
  expect(ok.stdout).toBe(`hi\n${ws}\n`);
  expect(ok.timedOut).toBe(false);

  const failed = await runCommand({ command: "echo oops >&2; exit 3", cwd: ws, timeoutSeconds: 10 });
  expect(failed).toEqual({ exitCode: 3, stdout: "", stderr: "oops\n", timedOut: false });

  const ctx = { workspaceReal: ws, exec: true, token: "agm_x" };
  const scope = { signal, output: () => {} };
  const inSub = (await handleRequest(
    ctx,
    { op: "exec", command: "pwd", cwd: "/workspace/sub", timeoutSeconds: 10, stream: false },
    scope,
  )) as { stdout: string };
  expect(inSub.stdout).toBe(`${path.join(ws, "sub")}\n`);
  expect(
    await errorCode(() =>
      handleRequest(ctx, { op: "exec", command: "pwd", cwd: "../", timeoutSeconds: 10, stream: false }, scope),
    ),
  ).toBe("outside_workspace");
});

test.skipIf(process.platform !== "linux" && process.platform !== "darwin")(
  "only an Orca message command receives a literal brief separately from the checked shell command",
  async () => {
    const ws = tempDir();
    dirs.push(ws);
    const exe = process.platform === "linux" ? "orca-ide" : "orca";
    writeFileSync(path.join(ws, exe), "#!/bin/sh\ncat\n", { mode: 0o700 });
    const ctx = { workspaceReal: ws, exec: true, token: "agm_x" };
    const scope = { signal: new AbortController().signal, output: () => {} };
    const orcaInput = "Read the git branch. Don't push.\n$(echo text)";
    const invoke = (command: string) =>
      handleRequest(ctx, { op: "exec", command, orcaInput, timeoutSeconds: 10, stream: false }, scope);
    const start = `${exe} 'orchestration' 'worker-start' '--from' 'term_1' '--spec-file' '-' --environment local --json`;
    const before = process.env.PATH;
    try {
      process.env.PATH = `${ws}:${before}`;
      expect(await invoke(start)).toMatchObject({ exitCode: 0, stdout: `${orcaInput}\n` });
      for (const command of [
        "sh",
        "cat",
        `${start} | cat`,
        `echo hi && ${start}`,
        start.replace("worker-start", "inbox"),
      ]) {
        expect(await errorCode(() => invoke(command))).toBe("bad_request");
      }
    } finally {
      process.env.PATH = before;
    }
  },
);

test("exec is refused when the runner was paired with --no-exec", async () => {
  const ws = tempDir();
  dirs.push(ws);
  const ctx = { workspaceReal: ws, exec: false, token: "agm_x" };
  const scope = { signal: new AbortController().signal, output: () => {} };
  expect(
    await errorCode(() =>
      handleRequest(ctx, { op: "exec", command: "echo hi", timeoutSeconds: 5, stream: false }, scope),
    ),
  ).toBe("exec_disabled");
});

test.skipIf(!posix)("exec streams output in batches while it runs", async () => {
  const ws = tempDir();
  dirs.push(ws);
  const chunks: string[] = [];
  const result = await runCommand({
    command: "echo a; sleep 0.3; echo b",
    cwd: ws,
    timeoutSeconds: 10,
    batchMs: 20,
    onOutput: (stream, chunk) => {
      if (stream === "stdout") chunks.push(chunk);
    },
  });
  expect(result.stdout).toBe("a\nb\n");
  expect(chunks.join("")).toBe("a\nb\n");
  expect(chunks.length).toBeGreaterThanOrEqual(2);
});

const python = Bun.which("python3") ?? (process.env.CI ? "python3" : null);

test.skipIf(!posix || !python)(
  "exec: a background process outlives the command, which answers at once with all it printed",
  async () => {
    const ws = tempDir();
    dirs.push(ws);
    const marker = path.join(ws, "marker");
    // Prints after the command has ended, as a dev server logs, then leaves a file: it died if the file is missing.
    // Python, as Node, dies of a closed output pipe (Bun's own children don't).
    const server = `import time, pathlib
for _ in range(12): print("tick", flush=True); time.sleep(0.1)
pathlib.Path(${JSON.stringify(marker)}).write_text("ok")`;
    const started = Date.now();
    const result = await runCommand({
      command: `nohup ${python} -c '${server}' & yes line | head -n 50000; echo started`,
      cwd: ws,
      timeoutSeconds: 10,
    });
    const took = Date.now() - started;
    expect(result.exitCode).toBe(0);
    expect(result.stdout.split("\n").filter((l) => l === "line")).toHaveLength(50000);
    expect(result.stdout).toContain("started\n");
    await Bun.sleep(1800);
    expect(existsSync(marker)).toBe(true);
    expect(took).toBeLessThan(900);
  },
  10_000,
);

test.skipIf(!posix)(
  "exec: endGroup (a command with Vault keys) ends its background child; without it the child lives on",
  async () => {
    const ws = tempDir();
    dirs.push(ws);
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const start = async (endGroup: boolean) => {
      const result = await runCommand({ command: "sleep 30 & echo $!", cwd: ws, timeoutSeconds: 10, endGroup });
      return Number(result.stdout.trim());
    };
    const keyed = await start(true);
    const unkeyed = await start(false);
    try {
      expect(keyed).toBeGreaterThan(0);
      expect(unkeyed).toBeGreaterThan(0);
      for (let i = 0; i < 50 && alive(keyed); i++) await Bun.sleep(100);
      expect(alive(keyed)).toBe(false);
      expect(alive(unkeyed)).toBe(true);
    } finally {
      if (alive(unkeyed)) process.kill(unkeyed, "SIGKILL");
    }
  },
  10_000,
);

test.skipIf(!posix)("exec keeps maxOutputBytes per stream, head and tail", async () => {
  const ws = tempDir();
  dirs.push(ws);
  const result = await runCommand({
    command: "yes x | head -c 10000",
    cwd: ws,
    timeoutSeconds: 10,
    maxOutputBytes: 1024,
  });
  expect(result.stdout).toContain("[… cut …]");
  expect(result.stdout.length).toBeLessThan(1100);
});

test.skipIf(!posix)(
  "exec times out: exit 124 and the process group is killed",
  async () => {
    const ws = tempDir();
    dirs.push(ws);
    const started = Date.now();
    const result = await runCommand({ command: "sleep 5", cwd: ws, timeoutSeconds: 1 });
    expect(result.exitCode).toBe(124);
    expect(result.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(4500);
  },
  10_000,
);

test.skipIf(!posix)(
  "exec timeout: a child that ignores SIGTERM is still killed after the grace",
  async () => {
    const ws = tempDir();
    dirs.push(ws);
    const marker = path.join(ws, "survived");
    const result = await runCommand({
      command: `(trap '' TERM; sleep 5; touch survived) & sleep 8`,
      cwd: ws,
      timeoutSeconds: 1,
    });
    expect(result.exitCode).toBe(124);
    await new Promise((r) => setTimeout(r, 5500));
    expect(existsSync(marker)).toBe(false);
  },
  15_000,
);

test.skipIf(!posix)(
  "exec cancel: exit 130 with canceled.killed",
  async () => {
    const ws = tempDir();
    dirs.push(ws);
    const controller = new AbortController();
    const started = Date.now();
    setTimeout(() => controller.abort(), 200);
    const result = await runCommand({ command: "sleep 5", cwd: ws, timeoutSeconds: 30, signal: controller.signal });
    expect(result.exitCode).toBe(130);
    expect(result.canceled).toEqual({ killed: true });
    expect(result.timedOut).toBe(false);
    expect(Date.now() - started).toBeLessThan(4500);
  },
  10_000,
);

test.skipIf(!posix || !hasGit)(
  "exec (run_code, skill scripts): a held push doesn't run, and says why; an approved one, or a push to a PR branch, runs",
  async () => {
    const { work, git } = gitRepo(dirs);
    mkdirSync(path.join(work, ".agentes"));
    writeFileSync(path.join(work, ".agentes", "run-1.sh"), "git push origin develop\n");
    writeFileSync(path.join(work, ".agentes", "run-2.sh"), "git push origin HEAD\n");
    writeFileSync(path.join(work, ".agentes", "run-3.sh"), `sh -c "git push origin develop"\n`);
    const ctx = { workspaceReal: work, exec: true, token: "agm_x" };
    const scope = { signal: new AbortController().signal, output: () => {} };
    const exec = (command: string, approved?: boolean) =>
      handleRequest(
        ctx,
        { op: "exec", command, timeoutSeconds: 30, stream: false, ...(approved ? { approved } : {}) },
        scope,
      ) as Promise<{ exitCode: number; stderr: string }>;
    expect(await errorCode(() => exec("bash .agentes/run-1.sh"))).toBe("approval_needed");
    const held = await exec("bash .agentes/run-1.sh").catch((err: Error) => err.message);
    expect(held).toStartWith("This push goes to the default branch develop: a person approves it first.");
    expect(held).toContain("make the same call again with why");
    // A person approved this very command: it runs.
    expect((await exec("bash .agentes/run-1.sh", true)).exitCode).toBe(0);
    // The pull request's own branch is ordinary work: the new commit goes up.
    git("commit", "-q", "--allow-empty", "-m", "fix");
    expect((await exec("bash .agentes/run-2.sh")).exitCode).toBe(0);
    expect(git("rev-parse", "origin/cursor/pap-582-fix")).toBe(git("rev-parse", "HEAD"));
    expect(await errorCode(() => exec("git push --force origin cursor/pap-582-fix"))).toBe("approval_needed");
    // A push behind a nested shell, on the command line or in the script, waits the same.
    expect(await errorCode(() => exec("sh -c 'git push origin develop'"))).toBe("approval_needed");
    expect(await errorCode(() => exec("bash .agentes/run-3.sh"))).toBe("approval_needed");
    expect(await errorCode(() => exec("git push origin HEAD:heads/develop"))).toBe("approval_needed");
  },
  30_000,
);

test.skipIf(!hasGit)(
  "a merge in a repository the agent merges in without asking runs and says so; everything else stays held",
  async () => {
    const { work, git } = gitRepo(dirs);
    git("remote", "set-url", "origin", "https://github.com/acme/app.git");
    git("branch", "feature");
    const ctx = { workspaceReal: work, exec: true, token: "agm_x" };
    const scope = { signal: new AbortController().signal, output: () => {} };
    const exec = (command: string, mergeRepos?: string[]) =>
      handleRequest(
        ctx,
        { op: "exec", command, timeoutSeconds: 30, stream: false, ...(mergeRepos ? { mergeRepos } : {}) },
        scope,
      ) as Promise<{ exitCode: number; merge?: unknown }>;
    expect(await errorCode(() => exec("git merge feature"))).toBe("approval_needed");
    expect(await errorCode(() => exec("git merge feature", ["acme/api"]))).toBe("approval_needed");
    expect(await exec("git merge feature", ["acme/app"])).toMatchObject({
      exitCode: 0,
      merge: { repo: "acme/app", pr: null, ref: "feature" },
    });
    // The list covers merges, never what comes with one.
    expect(await errorCode(() => exec("git merge feature && git push origin develop", ["acme/app"]))).toBe(
      "approval_needed",
    );
    expect(await errorCode(() => exec("git push origin develop", ["acme/app"]))).toBe("approval_needed");
    // Nothing held, nothing to report.
    expect(await exec("true", ["acme/app"])).not.toHaveProperty("merge");
    // Approved (a person, a saved rule, an agent that never asks): the merge is named for its receipt, in any repository.
    git("branch", "other");
    const approved = (await handleRequest(
      ctx,
      { op: "exec", command: "git merge other", timeoutSeconds: 30, stream: false, approved: true },
      scope,
    )) as { exitCode: number; merge?: unknown };
    expect(approved).toMatchObject({ exitCode: 0, merge: { repo: "acme/app", pr: null, ref: "other" } });
  },
  30_000,
);

test.skipIf(!posix || !hasGit)(
  "exec through our git proxy: a delete or a push to the default branch never runs, a person's approval or not",
  async () => {
    const { work, git } = gitRepo(dirs);
    git(
      "remote",
      "set-url",
      "--push",
      "origin",
      "https://agentes.test/api/git/0190a7b2-3c4d-7e5f-8a9b-0c1d2e3f4a5b/0190a7b2-3c4d-7e5f-8a9b-0c1d2e3f4a5c/acme/app.git",
    );
    const ctx = { workspaceReal: work, exec: true, token: "agm_x" };
    const scope = { signal: new AbortController().signal, output: () => {} };
    const exec = (command: string, approved: boolean) =>
      handleRequest(ctx, { op: "exec", command, timeoutSeconds: 30, stream: false, approved }, scope);
    for (const approved of [false, true]) {
      expect(await errorCode(() => exec("git push origin --delete cursor/pap-582-fix", approved))).toBe("not_allowed");
      expect(await errorCode(() => exec("git push origin develop", approved))).toBe("not_allowed");
    }
    expect(await exec("git push origin --delete cursor/pap-582-fix", true).catch((err: Error) => err.message)).toBe(
      `This deletes the remote branch cursor/pap-582-fix: ${DELETE_BRANCHES_POINTER}`,
    );
    // Not through the proxy: a person's approval lets it run, as before.
    git("config", "--unset-all", "remote.origin.pushurl");
    expect(await errorCode(() => exec("git push origin --delete cursor/pap-582-fix", false))).toBe("approval_needed");
  },
  30_000,
);
