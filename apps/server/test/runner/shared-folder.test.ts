import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readlinkSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ACCESS_LIMITS, parseAccess, type RunnerAccess } from "@agenteschat/adapters/machine-protocol";
import { allowedFor, foldersFor } from "../../runner/access";
import { configPath, writeConfig } from "../../runner/config";
import { lookFiles } from "../../runner/desktop-look";
import type { RunCommand } from "../../runner/service";
import {
  applySharedBin,
  duGb,
  ensureSingleShared,
  ensureSystemShared,
  joinShared,
  OWN_FILES_FIX,
  orgShared,
  shareAgentFiles,
  sharedSizeGb,
  systemShared,
  UNLINK_OLD,
  withShared,
} from "../../runner/shared-folder";
import { removeDirs, tempDir } from "./helpers";

const dirs: string[] = [];
afterEach(() => removeDirs(dirs));

const NOTHING: RunnerAccess = { folders: [], tools: { claude: true, codex: true, commands: true } };

function fakeRun(fail: Record<string, number> = {}) {
  const calls: string[] = [];
  const run: RunCommand = (file, args) => {
    calls.push([file, ...args].join(" "));
    const code = fail[file] ?? 0;
    return { code, output: code ? `${file}: not found` : "" };
  };
  return { run, calls };
}

test("system mode: the group, the folder (root and the group, setgid) with its default ACLs, then bin/ by umask", () => {
  const { run, calls } = fakeRun();
  expect(ensureSystemShared(systemShared(), run)).toEqual([]);
  expect(calls).toEqual([
    "groupadd --system -f agentes-shared",
    "install -d -m 0755 -o root -g root /srv/agentes",
    "install -d -m 2770 -o root -g agentes-shared /srv/agentes/shared",
    "setfacl -m g:agentes-shared:rwx,d:g:agentes-shared:rwX,d:m::rwX,d:o::- /srv/agentes/shared",
    'sh -c umask 007 && mkdir -p -- "$1" sh /srv/agentes/shared/bin',
  ]);
  // Nothing inside the folder is ever chmodded or chowned: an agent may have put a link there.
  expect(calls.filter((c) => /^(chmod|chown|install)/.test(c) && c.includes("/srv/agentes/shared/"))).toEqual([]);
});

test("without setfacl the folder is still made (and said); a group that can't be made stops there", () => {
  const noAcl = fakeRun({ setfacl: 127 });
  expect(ensureSystemShared(systemShared(), noAcl.run)).toEqual(["setfacl failed (127): setfacl: not found"]);
  expect(noAcl.calls.at(-1)).toStartWith("sh -c umask 007");

  const noGroup = fakeRun({ groupadd: 10 });
  expect(ensureSystemShared(systemShared(), noGroup.run)).toHaveLength(1);
  expect(noGroup.calls).toEqual(["groupadd --system -f agentes-shared"]);
});

test("the server's own computer: a folder and a group per organization's runner", () => {
  expect(systemShared("0a1b2c3d")).toEqual({ path: "/srv/agentes/shared-0a1b2c3d", group: "agentes-sh-0a1b2c3d" });
  expect(systemShared()).toEqual({ path: "/srv/agentes/shared", group: "agentes-shared" });
});

const TOGETHER = [
  "01a20479-cd97-7319-8a11-3f0c9d2e7b41",
  "01a20479-ced6-726d-9b22-a1d4e8f05c62",
  "01a20479-d001-7042-8c33-5b7e1f924d83",
  "01a20479-d15c-739d-ad44-c96a30b8e7f4",
];
const APART = "01a31111-0000-7000-8000-0123456789ab";
const OLD = { path: "/srv/agentes/shared-01a20479", group: "agentes-sh-01a20479" };

function orgHomes(machineIds: string[]) {
  const orgs = tempDir("orgs-");
  dirs.push(orgs);
  return machineIds.map((machineId, i) => {
    const home = path.join(orgs, `0b4e6f2a-5c1d-4e8f-9a7b-00000000000${i}`);
    writeConfig({ machineId, managedBy: "host" }, home);
    return home;
  });
}

test("the server's own computer: organizations created seconds apart each get a folder and a group, new or updated", () => {
  const homes = orgHomes(TOGETHER);
  for (const there of [[], [OLD.path]]) {
    const specs = homes.map((home, i) => orgShared(home, TOGETHER[i] as string, (p) => there.includes(p)));
    expect(new Set([OLD.path, ...specs.map((s) => s.path)]).size).toBe(5);
    expect(new Set([OLD.group, ...specs.map((s) => s.group)]).size).toBe(5);
    for (const s of specs) {
      expect(s.group.length).toBeLessThanOrEqual(32);
      expect(s.old).toEqual(OLD);
    }
  }
});

test("the server's own computer: the old folder stays its runner's only when it is surely nobody else's", () => {
  const id = TOGETHER[0] as string;
  const [home = "", other = ""] = orgHomes([id, APART]);
  const own = { path: "/srv/agentes/shared-3f0c9d2e7b41", group: "agentes-sh-3f0c9d2e7b41", old: OLD };
  const shared = (...there: string[]) => orgShared(home, id, (p) => there.includes(p));
  expect(shared(OLD.path)).toEqual(OLD);
  expect(shared()).toEqual(own);
  expect(shared(OLD.path, own.path)).toEqual(own);
  // A folder beside the organizations' that is none of them says nothing about whose the old one is.
  mkdirSync(path.join(path.dirname(home), "lost+found"));
  expect(shared(OLD.path)).toEqual(OLD);
  writeFileSync(configPath(other), "{");
  expect(shared(OLD.path)).toEqual(own);
  writeFileSync(configPath(other), "{}");
  expect(shared(OLD.path)).toEqual(own);
});

test("an agent's user leaves the old group before it joins its own, and says when it couldn't", () => {
  const spec = { ...systemShared("3f0c9d2e7b41"), old: OLD };
  const join = (groups: string, fail = 0) => {
    const { run, calls } = fakeRun(fail ? { gpasswd: fail } : {});
    const problems = joinShared("ag-a1b2c3d4", "/home/ag-a1b2c3d4", spec, (file, args) => {
      const r = run(file, args);
      return file === "id" ? { code: 0, output: groups } : r;
    });
    return { problems, calls: calls.map((c) => c.replace(UNLINK_OLD, "UNLINK_OLD")) };
  };
  const as = "/usr/sbin/runuser -u ag-a1b2c3d4 --";
  const after = [
    `${as} sh -c UNLINK_OLD sh /home/ag-a1b2c3d4/shared ${OLD.path}`,
    "usermod -aG agentes-sh-3f0c9d2e7b41 ag-a1b2c3d4",
    `${as} ln -s /srv/agentes/shared-3f0c9d2e7b41 /home/ag-a1b2c3d4/shared`,
  ];
  expect(join("ag-a1b2c3d4 kvm agentes-sh-01a20479")).toEqual({
    problems: [],
    calls: ["id -nG ag-a1b2c3d4", "gpasswd -d ag-a1b2c3d4 agentes-sh-01a20479", ...after],
  });
  expect(join("ag-a1b2c3d4 agentes-sh-3f0c9d2e7b41").calls).toEqual(["id -nG ag-a1b2c3d4", ...after]);
  expect(join("ag-a1b2c3d4 agentes-sh-01a20479", 1).problems).toEqual(["gpasswd failed (1): gpasswd: not found"]);
});

test.if(process.platform !== "win32")("only the link to the old folder goes, and nothing in the folder", () => {
  const home = tempDir("home-");
  dirs.push(home);
  const old = path.join(home, "old");
  const link = path.join(home, "shared");
  mkdirSync(old);
  writeFileSync(path.join(old, "kept"), "x");
  const unlink = () => spawnSync("sh", ["-c", UNLINK_OLD, "sh", link, old]).status;
  symlinkSync(home, link);
  expect(unlink()).toBe(0);
  expect(readlinkSync(link)).toBe(home);
  spawnSync("ln", ["-sfn", old, link]);
  expect(unlink()).toBe(0);
  expect(existsSync(link)).toBe(false);
  expect(existsSync(path.join(old, "kept"))).toBe(true);
  mkdirSync(link);
  expect(unlink()).toBe(0);
  expect(existsSync(link)).toBe(true);
});

test("single-user mode: <workspace>/shared with its bin/", () => {
  const ws = tempDir("shared-ws-");
  dirs.push(ws);
  expect(ensureSingleShared(ws)).toBe(path.join(ws, "shared"));
  expect(existsSync(path.join(ws, "shared", "bin"))).toBe(true);
  // Again: what is there stays.
  writeFileSync(path.join(ws, "shared", "notes.txt"), "kept");
  ensureSingleShared(ws);
  expect(existsSync(path.join(ws, "shared", "notes.txt"))).toBe(true);
});

test("the shared folder is granted to every agent, once; file access follows the grant", () => {
  const ws = tempDir("shared-grant-");
  dirs.push(ws);
  const shared = ensureSingleShared(ws);
  const access = withShared(
    {
      ...NOTHING,
      folders: [
        { path: "/data", agents: ["agent-1"] },
        { path: shared, agents: ["agent-1"] },
      ],
    },
    shared,
  );
  expect(access.folders).toEqual([
    { path: shared, agents: ["*"] },
    { path: "/data", agents: ["agent-1"] },
  ]);
  expect(withShared(access, shared)).toBe(access);
  expect(withShared(NOTHING, null)).toBe(NOTHING);

  expect(foldersFor(access, "agent-2")).toEqual([shared]);
  expect(foldersFor(access, "agent-1")).toEqual([shared, "/data"]);
  // First: the server keeps only the first ACCESS_LIMITS.folders of a report, so 100 folders never hide it.
  const full = withShared(
    { ...NOTHING, folders: Array.from({ length: ACCESS_LIMITS.folders }, (_, i) => ({ path: `/d${i}`, agents: [] })) },
    shared,
  );
  expect(parseAccess(full)?.folders[0]).toEqual({ path: shared, agents: ["*"] });
  expect(foldersFor(access, undefined)).toEqual([]);
  expect(allowedFor(access, "agent-2", path.join(shared, "repo", "README.md"))).toBe(true);
  expect(allowedFor(access, "agent-2", "/data/x")).toBe(false);
});

test("du's total: kilobytes to GB with one decimal, even after its complaints; nothing printed is unknown", async () => {
  expect(duGb("1048576\t/srv/agentes/shared\n")).toBe(1);
  expect(duGb("209716\t/x\n")).toBe(0.2);
  expect(duGb("")).toBeNull();
  if (process.platform === "win32") return;
  const dir = tempDir("shared-du-");
  dirs.push(dir);
  writeFileSync(path.join(dir, "a"), Buffer.alloc(4096));
  expect(await sharedSizeGb(dir)).toBe(0);
});

test("the desktop's file manager has a Shared bookmark only where there is a shared folder", () => {
  const o = {
    theme: "stock" as const,
    dock: "panel" as const,
    agent: { handle: "ada", name: "Ada" },
    shell: "/bin/bash",
    browser: ["/bin/true"],
  };
  const bookmarks = (shared?: string) =>
    lookFiles("/home/ag-01a142cb", { ...o, ...(shared ? { shared } : {}) })
      .find((f) => f.path === ".config/gtk-3.0/bookmarks")
      ?.data.toString();
  expect(bookmarks("/srv/agentes/shared")).toBe("file:///srv/agentes/shared Shared\n");
  expect(bookmarks()).toBeUndefined();
});

test("files agents moved or copied in are handed to the group, each agent fixing its own, only where some are", async () => {
  const calls: string[][] = [];
  const exec = async (file: string, args: string[]) => {
    calls.push([file, ...args]);
    // Root's listing: who owns what the group can't change (uid 0's bin/ never is an agent).
    return { stdout: args.includes("runuser") || args.includes("/usr/sbin/runuser") ? "" : "0\n20001\n" };
  };
  const users = [
    { user: "ag-0a1b2c3d", uid: 20001 },
    { user: "ag-4e5f6a7b", uid: 20002 },
  ];
  expect(await shareAgentFiles(systemShared(), users, exec)).toEqual([]);
  expect(calls).toHaveLength(2);
  expect(calls[0]?.slice(0, 5)).toEqual(["nice", "-n", "19", "sh", "-c"]);
  expect(calls[0]?.slice(-2)).toEqual(["/srv/agentes/shared", "agentes-shared"]);
  // As the owner itself, never root: only ag-0a1b2c3d has such files.
  expect(calls[1]?.slice(0, 7)).toEqual(["nice", "-n", "19", "/usr/sbin/runuser", "-u", "ag-0a1b2c3d", "--"]);
  expect(calls[1]?.slice(-3)).toEqual([
    "/srv/agentes/shared",
    "agentes-shared",
    "g:agentes-shared:rwx,d:g:agentes-shared:rwX,d:m::rwX,d:o::-",
  ]);
  const failing = async () => {
    throw new Error("find: not found");
  };
  expect(await shareAgentFiles(systemShared(), users, failing)).toEqual([
    "couldn't list the shared folder: find: not found",
  ]);
});

test("the owner's fix: a moved-in folder gets setgid and the group's rwx, a 644 file the group's read and write", () => {
  if (process.platform === "win32") return;
  const dir = tempDir("shared-fix-");
  dirs.push(dir);
  const group = spawnSync("id", ["-gn"]).stdout.toString().trim();
  mkdirSync(path.join(dir, "render"));
  chmodSync(path.join(dir, "render"), 0o755);
  writeFileSync(path.join(dir, "render", "cut.mp4"), "x");
  chmodSync(path.join(dir, "render", "cut.mp4"), 0o644);
  writeFileSync(path.join(dir, "run.sh"), "x");
  chmodSync(path.join(dir, "run.sh"), 0o755);
  const r = spawnSync("sh", ["-c", OWN_FILES_FIX, "sh", dir, group, `g:${group}:rwx`]);
  expect(r.status).toBe(0);
  const mode = (p: string) => statSync(path.join(dir, p)).mode & 0o7777;
  expect(mode("render") & 0o2070).toBe(0o2070);
  expect(mode("render/cut.mp4") & 0o060).toBe(0o060);
  expect(mode("run.sh") & 0o070).toBe(0o070);
});

test("applySharedBin preserves Windows Path casing instead of overwriting PATH with only shared/bin", () => {
  // Folders without a drive letter: on the POSIX machine the test runs on, `path.delimiter` is the drive's colon.
  const existing = ["/windows/system32", "/users/user/.local/bin"].join(path.delimiter);
  const env: Record<string, string | undefined> = { Path: existing };
  const shared = path.join("/users/user/agentes", "shared");
  applySharedBin(env, shared, "win32");

  expect(env.PATH).toBeUndefined();
  expect(env.Path).toBe(`${existing}${path.delimiter}${path.join(shared, "bin")}`);

  // Idempotent on second call.
  applySharedBin(env, shared, "win32");
  expect(env.Path).toBe(`${existing}${path.delimiter}${path.join(shared, "bin")}`);

  // POSIX still uses PATH directly.
  const posixEnv: Record<string, string | undefined> = { PATH: "/usr/bin" };
  applySharedBin(posixEnv, "/srv/shared", "linux");
  expect(posixEnv.PATH).toBe(`/usr/bin${path.delimiter}${path.join("/srv/shared", "bin")}`);
});
