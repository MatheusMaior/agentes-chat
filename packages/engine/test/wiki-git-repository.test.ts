import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type GitSnapshot, wikiGitEnvironment, withGitIndex } from "../src/wiki-git-repository";

import { env, run } from "./wiki-git-fixture";

let root: string;
let bare: string;
let source: string;

const open = <T>(use: (repo: GitSnapshot) => Promise<T>, directory = "docs/wiki", branch = "main") =>
  withGitIndex({ remote: bare, directory, branch }, env, use);
const noop = async () => {};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "wiki-test-"));
  bare = join(root, "bare");
  source = join(root, "source");
  run(root, "init", "-q", "--bare", "-b", "main", bare);
  run(root, "init", "-q", "-b", "main", source);
  run(source, "remote", "add", "origin", bare);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function seed() {
  await mkdir(join(source, "docs/wiki"), { recursive: true });
  await writeFile(join(source, "docs/wiki/Guide.md"), "\uFEFF# Welcome\r\n\r\n");
  await writeFile(join(source, "docs/wiki/.hidden.md"), "hidden");
  await writeFile(join(source, "notes.md"), "outside");
  await writeFile(join(source, "docs/wiki/file.txt"), "other");
  await symlink("../..", join(source, "docs/wiki/link"));
  await symlink("../../notes.md", join(source, "docs/wiki/alias.md"));
  run(source, "add", ".");
  run(source, "commit", "-qm", "Initial notes");
  run(source, "push", "-q", "origin", "main");
}

test("a bare index reads only ordinary Markdown blobs and publishes a single commit without changing unrelated files", async () => {
  await seed();
  run(bare, "config", "uploadpack.allowFilter", "true");
  run(bare, "config", "uploadpack.allowAnySHA1InWant", "true");
  const before = run(bare, "rev-parse", "main").trim();
  const after = await open(async (repo) => {
    expect(repo.head).toBe(before);
    expect([...repo.files.keys()]).toEqual(["Guide.md"]);
    expect(repo.files.get("Guide.md")?.body).toBe("\uFEFF# Welcome\r\n\r\n");
    return repo.publish(
      new Map([
        ["Guide.md", "Updated\n"],
        ["team/new file.markdown", "## New"],
        ["blank.md", ""],
      ]),
      noop,
    );
  });
  expect(after).toBe(run(bare, "rev-parse", "main").trim());
  expect(run(bare, "rev-parse", "main^").trim()).toBe(before);
  expect(run(bare, "show", "main:docs/wiki/Guide.md")).toBe("Updated\n");
  expect(run(bare, "show", "main:docs/wiki/team/new file.markdown")).toBe("## New");
  expect(run(bare, "show", "main:docs/wiki/blank.md")).toBe("");
  expect(run(bare, "show", "main:notes.md")).toBe("outside");
  expect(run(bare, "diff", "--name-only", before, "main").trim().split("\n")).toEqual([
    "docs/wiki/Guide.md",
    "docs/wiki/blank.md",
    "docs/wiki/team/new file.markdown",
  ]);
});

test("symlinks never become a sync root, parent directory, or writable note", async () => {
  await seed();
  for (const path of ["link/notes.md", "alias.md", "../notes.md", ".git/hook.md", "file.txt/inner.md"]) {
    await expect(open((repo) => repo.publish(new Map([[path, "change"]]), noop))).rejects.toMatchObject({
      code: "wiki.git_invalid_path",
    });
  }
  await expect(open(noop, "docs/wiki/link/subdir")).rejects.toMatchObject({ code: "wiki.git_invalid_path" });
  expect(run(bare, "show", "main:notes.md")).toBe("outside");
});

test("an empty repository can start at its root, a missing branch of a nonempty one cannot", async () => {
  await open((repo) => repo.publish(new Map([["Start.md", ""]]), noop), ".");
  expect(run(bare, "show", "main:Start.md")).toBe("");
  await expect(open(noop, ".", "typo")).rejects.toMatchObject({ code: "wiki.git_invalid_branch" });
});

test("a changed branch rejects a stale push and keeps its commit", async () => {
  await seed();
  await expect(
    open((repo) =>
      repo.publish(new Map([["Guide.md", "wiki"]]), async () => {
        await writeFile(join(source, "docs/wiki/Guide.md"), "other person");
        run(source, "commit", "-qam", "Remote edit");
        run(source, "push", "-q", "origin", "main");
      }),
    ),
  ).rejects.toMatchObject({ code: "wiki.git_push_failed" });
  expect(run(bare, "show", "main:docs/wiki/Guide.md")).toBe("other person");
});

test("the HTTPS connection pins the checked address and refuses redirects and private targets", async () => {
  const target = {
    remote: "https://git.example.com:8443/acme/notes",
    directory: "wiki",
    branch: "main",
    authorization: "Basic fake",
  };
  const config = await wikiGitEnvironment({ ...target, resolveHost: async () => ["93.184.216.34"] });
  const byKey = Object.fromEntries(
    Array.from({ length: Number(config.GIT_CONFIG_COUNT) }, (_, i) => [
      config[`GIT_CONFIG_KEY_${i}`],
      config[`GIT_CONFIG_VALUE_${i}`],
    ]),
  );
  expect(byKey["http.curloptResolve"]).toBe("git.example.com:8443:93.184.216.34");
  expect(byKey["http.followRedirects"]).toBe("false");
  await expect(wikiGitEnvironment({ ...target, resolveHost: async () => ["127.0.0.1"] })).rejects.toMatchObject({
    code: "wiki.git_connection_unavailable",
  });
});
