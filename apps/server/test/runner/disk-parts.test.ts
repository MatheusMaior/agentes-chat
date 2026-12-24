import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { AGENT_WORKER_HOMES } from "@agenteschat/adapters/command-policy";
import { AGENT_HOMES } from "../../runner/agent-users";
import {
  agentsDisk,
  DISK_PARTS_FILE,
  diskPartPaths,
  findRepos,
  keepDiskParts,
  keptDiskParts,
  measureDiskParts,
} from "../../runner/disk-parts";

const tmp = () => realpathSync(mkdtempSync(path.join(tmpdir(), "disk-parts-")));

describe("disk parts", () => {
  test("narrower paths come before the folders holding them, so du counts each byte for its own kind", () => {
    const home = `${AGENT_WORKER_HOMES}/0a1b2c3d`;
    const repo = "/srv/agentes/ada-0a1b2c3d/site";
    const paths = diskPartPaths({ workspace: "/srv/agentes", homes: [home], repos: [repo] });
    const at = (p: string) => paths.findIndex(([, q]) => q === p);
    expect(paths[at(repo)]?.[0]).toBe("projects");
    expect(at(repo)).toBeLessThan(at("/srv/agentes"));
    expect(paths[at(`${home}/.cache`)]?.[0]).toBe("caches");
    expect(at(`${home}/.bun/install/cache`)).toBeLessThan(at(`${home}/.bun`));
    expect(paths[at(`${home}/.local`)]?.[0]).toBe("apps");
    expect(at(`${home}/.local`)).toBeLessThan(at(AGENT_WORKER_HOMES));
    expect(at("/var/cache/agentes-git")).toBeLessThan(at("/var/cache"));
    expect(at("/var/cache")).toBeLessThan(at("/var"));
    expect(at("/usr/local")).toBeLessThan(at("/usr"));
    expect(paths[at("/usr")]?.[0]).toBe("system");
  });

  test("checkouts are found a few folders deep, never inside node_modules, a hidden folder or another checkout", () => {
    const root = tmp();
    for (const dir of [
      "ada/site/.git",
      "ada/site/vendor/lib/.git",
      "ada/work/api/.git",
      "ada/node_modules/pkg/.git",
      "ada/.cache/x/.git",
      "bob/a/b/c/deep/.git",
    ]) {
      mkdirSync(path.join(root, dir), { recursive: true });
    }
    expect(findRepos([root]).sort()).toEqual([path.join(root, "ada/site"), path.join(root, "ada/work/api")]);
  });

  test("du's totals add up by kind in GB; paths it never printed and lines of other paths count nothing", async () => {
    const workspace = tmp();
    const repo = path.join(workspace, "ada", "site");
    mkdirSync(path.join(repo, ".git"), { recursive: true });
    let asked: string[] = [];
    const parts = await measureDiskParts({ workspace, homes: [], repos: [repo, path.join(workspace, "gone")] }, (p) => {
      asked = p;
      return Promise.resolve(`${3 * 2 ** 20}\t${repo}\n${2 ** 20 / 2}\t${workspace}\n99\t/elsewhere\ngarbage\n`);
    });
    expect(asked.indexOf(repo)).toBeGreaterThanOrEqual(0);
    expect(asked.indexOf(repo)).toBeLessThan(asked.indexOf(workspace));
    expect(asked).not.toContain(path.join(workspace, "gone"));
    expect(parts?.parts).toMatchObject({ projects: 3, agents: 0.5 });
    expect(parts?.agents).toEqual({});
    expect(await measureDiskParts({ workspace, homes: [], repos: [] }, () => Promise.resolve(null))).toBeNull();
    expect(await measureDiskParts({ workspace: path.join(workspace, "nope"), homes: [], repos: [] })).toBeNull();
  });

  test("the agents' disk: their homes in system mode on Linux, where a Cloud computer's data disk is; else the workspace", () => {
    expect(agentsDisk("/root/agentes/acme", false)).toBe("/root/agentes/acme");
    expect(agentsDisk("/root/agentes/acme", true)).toBe(
      process.platform === "linux" ? AGENT_HOMES : "/root/agentes/acme",
    );
  });

  test("only paths on the disk measured count, which needn't be the workspace's", async () => {
    const workspace = tmp();
    let asked: string[] = [];
    const run = (p: string[]) => {
      asked = p;
      return Promise.resolve("");
    };
    await measureDiskParts({ workspace, disk: workspace, homes: [], repos: [] }, run);
    expect(asked).toContain(workspace);
    // A folder that isn't there: nothing to measure on it.
    expect(
      await measureDiskParts({ workspace, disk: path.join(workspace, "nope"), homes: [], repos: [] }, run),
    ).toBeNull();
  });

  test("each agent's home adds up its own lines, of every kind, and nothing of another home sharing its name's start", async () => {
    const root = tmp();
    const ada = path.join(root, "ag-0a1b2c3d");
    const adam = path.join(root, "ag-0a1b2c3d2");
    const bob = path.join(root, "ag-99999999");
    for (const dir of [path.join(ada, "site", ".git"), path.join(ada, ".cache"), adam, bob]) {
      mkdirSync(dir, { recursive: true });
    }
    const adaId = "00000000-0000-4000-8000-00000000000a";
    const adamId = "00000000-0000-4000-8000-00000000000b";
    const ids = { [ada]: adaId, [adam]: adamId, [bob]: "00000000-0000-4000-8000-00000000000c" };
    let asked: string[] = [];
    const gb = 2 ** 20;
    const measure = await measureDiskParts(
      { workspace: root, homes: [ada, adam, bob], repos: [path.join(ada, "site")], agents: ids },
      (p) => {
        asked = p;
        const lines = [
          [2 * gb, path.join(ada, "site")],
          [gb, path.join(ada, ".cache")],
          [gb / 2, ada],
          [4 * gb, adam],
          [10, bob],
          [5 * gb, root],
        ];
        return Promise.resolve(lines.map(([kb, p]) => `${kb}\t${p}`).join("\n"));
      },
    );
    // Each home on its own, before the folder holding it, so du leaves each home's own total on its line.
    expect(asked.indexOf(ada)).toBeLessThan(asked.indexOf(root));
    expect(measure?.agents).toEqual({ [adamId]: 4, [adaId]: 3.5 });
    expect(Object.keys(measure?.agents ?? {})[0]).toBe(adamId);
    expect(measure?.parts).toMatchObject({ projects: 2, caches: 1, agents: 9.5 });
  });

  test("a measure kept in the runner's home stands until it is older than asked, and one kept without agents doesn't", () => {
    const home = tmp();
    const measure = {
      parts: { projects: 1, apps: 2, agents: 3, caches: 4, system: 5 },
      agents: { "00000000-0000-4000-8000-00000000000a": 2.5 },
    };
    expect(keptDiskParts(home, 1000)).toBeNull();
    keepDiskParts(home, measure, 10_000);
    expect(keptDiskParts(home, 1000, 10_500)).toEqual(measure);
    expect(keptDiskParts(home, 1000, 11_000)).toBeNull();
    writeFileSync(path.join(home, DISK_PARTS_FILE), JSON.stringify({ at: 10_000, parts: measure.parts }));
    expect(keptDiskParts(home, 1000, 10_500)).toBeNull();
  });
});
