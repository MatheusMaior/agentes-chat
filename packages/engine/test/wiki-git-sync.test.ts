import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, schema } from "@agenteschat/db";
import { type ConnectorDeps, createApiKeyConnection } from "../src/connectors/connections";
import {
  createWikiPage,
  deleteWikiPage,
  getWikiPage,
  purgeDeletedWikiPages,
  purgeWikiPages,
  setWikiFolderAudience,
  setWikiPageAudience,
  setWikiPageLock,
  updateWikiPage,
} from "../src/wiki";
import { withGitIndex } from "../src/wiki-git-repository";
import {
  configureWikiGitSync,
  getWikiGitConflict,
  getWikiGitSync,
  removeWikiGitSync,
  resolveWikiGitConflict,
  runDueWikiGitSyncs,
  setWikiGitSyncEnabled,
  syncWikiGitRepository,
  type WikiGitSyncDeps,
} from "../src/wiki-git-sync";
import { requestReset, resetWorkspace } from "../src/workspace-reset";
import { type Fixture, setup } from "./fixtures";
import { env, run } from "./wiki-git-fixture";

let f: Fixture;
let root: string;
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  await f?.close();
});

async function workspace() {
  f = await setup();
  const { db, pubsub } = f;
  const userId = f.owner.id;
  const orgId = f.org.id;
  root = await mkdtemp(join(tmpdir(), "wiki-sync-test-"));
  const bare = join(root, "notes.git");
  run(root, "init", "-q", "--bare", "-b", "main", bare);
  const connectors: ConnectorDeps = {
    db,
    keyWrappers: [f.keyWrapper],
    publicUrl: "https://chat.example.com",
    http: Object.assign(async () => Response.json({ id: 42, username: "demo" }), { preconnect: () => {} }),
  };
  const key = { connector: "gitlab", apiKey: "glpat-team-000000000000" };
  const connection = await createApiKeyConnection(connectors, userId, orgId, key);
  const wiki = { db, pubsub };
  const actor = { type: "person" as const, userId };
  let time = Date.now();
  const advance = (min: number) => {
    time += min * 60_000;
  };
  const deps: WikiGitSyncDeps = {
    db,
    connectors,
    wiki,
    now: () => new Date(time),
    withRepository: async (target, use) => {
      expect(target.remote).toBe("https://gitlab.com/acme/team/notes.git");
      expect(target.authorization).toBe(`Basic ${Buffer.from(`oauth2:${key.apiKey}`).toString("base64")}`);
      return withGitIndex({ ...target, remote: bare }, env, use);
    },
  };
  const config = await configureWikiGitSync(deps, userId, orgId, {
    connectionId: connection.id,
    repoPath: "gitlab:acme/team/notes",
    directory: "docs/wiki",
    branch: "main",
  });
  const saved = () => getWikiGitSync(deps, userId, orgId);
  const sync = () => syncWikiGitRepository(deps, userId, orgId);
  const remote = (changes: Record<string, string>) =>
    withGitIndex({ ...config, remote: bare }, env, (repo) =>
      repo.publish(new Map(Object.entries(changes)), async () => {}),
    );
  const show = (path: string) => run(bare, "show", `main:docs/wiki/${path}`);
  const remove = (path: string) => {
    const clone = join(root, crypto.randomUUID());
    run(root, "clone", "-q", bare, clone);
    run(clone, "rm", "-q", `docs/wiki/${path}`);
    run(clone, "commit", "-qm", "Delete file");
    run(clone, "push", "-q", "origin", "main");
  };
  const page = (ref: string) => getWikiPage(db, actor, orgId, ref);
  const create = (title: string, body: string, folder = "") =>
    createWikiPage(wiki, actor, orgId, { title, folder, body }, { allowDuplicate: true });
  const edit = async (ref: string, body: string) =>
    updateWikiPage(wiki, actor, orgId, ref, { baseVersion: (await page(ref)).version, body });
  const detail = async () => {
    const item = (await saved())?.conflicts[0];
    if (!item) throw new Error("Expected a pending conflict");
    return getWikiGitConflict(deps, userId, orgId, item.id);
  };
  const resolve = (item: { id: string; revision: string }, choice: "wiki" | "git" | "merge", body?: string) =>
    resolveWikiGitConflict(deps, userId, orgId, item.id, { choice, revision: item.revision, body });
  return {
    db,
    orgId,
    userId,
    config,
    connection,
    actor,
    key,
    wiki,
    advance,
    deps,
    create,
    edit,
    page,
    remote,
    remove,
    show,
    saved,
    sync,
    detail,
    resolve,
  };
}

test("a real Git branch and the wiki exchange pages, merge independent edits, and leave no empty commits", async () => {
  const w = await workspace();
  await w.remote({ "Team/First draft.markdown": "1\n2\n3\n", "Else/First draft.md": "other" });
  await w.create("Release notes", "ready", "Team");
  expect(await w.saved()).toMatchObject({ pendingCount: 1, pending: [{ title: "Release notes" }] });
  const result = await w.sync();
  expect(result).toMatchObject({ pulled: 2, pushed: 1, conflicts: 0 });
  expect(w.show("Team/release-notes.md")).toBe("ready");
  expect(await w.saved()).toMatchObject({ lastCommit: result.lastCommit, pendingCount: 0 });
  expect(await w.sync()).toEqual({ ...result, pulled: 0, pushed: 0 });
  const [draft] = await w.db
    .select()
    .from(schema.wikiPages)
    .where(
      and(
        eq(schema.wikiPages.orgId, w.orgId),
        eq(schema.wikiPages.folder, "Team"),
        eq(schema.wikiPages.title, "First draft"),
      ),
    );
  if (!draft) throw new Error("Missing draft");
  await w.edit(draft.id, "ONE\n2\n3\n");
  await w.remote({ "Team/First draft.markdown": "1\n2\nTHREE\n" });
  expect(await w.sync()).toMatchObject({ pulled: 1, pushed: 1, conflicts: 0 });
  expect(w.show("Team/First draft.markdown")).toBe("ONE\n2\nTHREE\n");
  expect((await w.page(draft.id)).body).toBe(w.show("Team/First draft.markdown"));
  expect(await w.sync()).toMatchObject({ pulled: 0, pushed: 0, conflicts: 0 });
}, 20_000);

test("first contact never picks a winner, shows all Markdown and rejects review after a new edit", async () => {
  const w = await workspace();
  const local = await w.create("Readme", "local");
  const text = "docs\n".repeat(1_000);
  await w.remote({ "README.md": text, "Notes.md": "changed" });
  expect(await w.sync()).toMatchObject({ conflicts: 1, pushed: 0, pulled: 1 });
  const initial = await w.detail();
  expect(initial).toMatchObject({ wikiBody: "local", gitBody: text, baseBody: null });
  expect(w.show("README.md")).toBe(text);
  expect((await w.page(local.id)).body).toBe("local");
  expect((await w.saved())?.conflicts[0]).not.toHaveProperty("wikiBody");
  await w.edit(local.id, "newer");
  await expect(w.resolve(initial, "git")).rejects.toMatchObject({ code: "wiki.git_conflict_changed" });
  expect((await w.page(local.id)).body).toBe("newer");
  const second = await w.detail();
  await w.remote({ "README.md": "new remote" });
  expect(await w.sync()).toMatchObject({ conflicts: 1, pulled: 0, pushed: 0 });
  await expect(w.resolve(second, "wiki")).rejects.toMatchObject({ code: "wiki.git_conflict_changed" });
  const current = await w.detail();
  expect(current.gitBody).toBe("new remote");
  expect(await w.resolve(current, "merge", "newer\nnew remote")).toMatchObject({ pendingCount: 1, conflicts: [] });
  expect(await w.sync()).toMatchObject({ conflicts: 0, pulled: 0, pushed: 1 });
  expect(w.show("README.md")).toBe("newer\nnew remote");
  expect((await w.page(local.id)).body).toBe("newer\nnew remote");
  await w.edit(local.id, "my edit");
  await w.remote({ "README.md": "their edit" });
  expect(await w.sync()).toMatchObject({ conflicts: 1 });
  const overlap = await w.detail();
  expect(overlap.baseBody).toBe("newer\nnew remote");
  await w.resolve(overlap, "git");
  expect((await w.page(local.id)).body).toBe("their edit");
  expect(await w.sync()).toMatchObject({ pushed: 0, pulled: 0, conflicts: 0 });
}, 20_000);

test("deletions always need review, even for an edited or empty page, and a local trash operation does not erase Git", async () => {
  const w = await workspace();
  const page = await w.create("Empty", "");
  const another = await w.create("Another", "keep my file");
  expect(await w.sync()).toMatchObject({ pushed: 2 });
  w.remove("empty.md");
  expect(await w.sync()).toMatchObject({ conflicts: 1, pushed: 0 });
  const item = await w.detail();
  expect(item.kind).toBe("deleted");
  await w.resolve(item, "wiki");
  expect(await w.sync()).toMatchObject({ pushed: 1, conflicts: 0 });
  expect(w.show("empty.md")).toBe("");
  await w.edit(page.id, "changed locally");
  w.remove("empty.md");
  expect(await w.sync()).toMatchObject({ conflicts: 1, pushed: 0 });
  await w.resolve(await w.detail(), "git");
  await expect(w.page(page.id)).rejects.toThrow();
  await deleteWikiPage(w.wiki, w.actor, w.orgId, another.id);
  expect(await w.sync()).toMatchObject({ pushed: 0, pulled: 0, conflicts: 0 });
  expect(w.show("another.md")).toBe("keep my file");
  await expect(w.page(another.id)).rejects.toThrow();
}, 20_000);

test("manual and scheduled trash purges drop stored Markdown without reimporting the file from Git", async () => {
  const w = await workspace();
  const first = await w.create("Manual", "base one");
  const second = await w.create("Scheduled", "base two");
  expect(await w.sync()).toMatchObject({ pushed: 2 });
  await w.edit(first.id, "local change");
  await w.remote({ "manual.md": "incoming change" });
  expect(await w.sync()).toMatchObject({ conflicts: 1 });
  for (const page of [first, second]) await deleteWikiPage(w.wiki, w.actor, w.orgId, page.id);
  expect(await purgeWikiPages(w.wiki, w.userId, w.orgId, [first.id])).toEqual({ purged: 1, kept: 0 });
  const files = schema.wikiGitSyncFiles;
  const mappings = () => w.db.select().from(files).where(eq(files.orgId, w.orgId)).orderBy(files.filePath);
  const cleared = {
    pageId: null,
    blobSha: null,
    commonBody: "",
    conflictKind: null,
    conflictBase: null,
    conflictRemote: null,
    conflictAt: null,
  };
  expect(await mappings()).toMatchObject([
    { filePath: "manual.md", ...cleared },
    { filePath: "scheduled.md", pageId: second.id, commonBody: "base two" },
  ]);
  expect(await purgeDeletedWikiPages(w.db, new Date(Date.now() + 31 * 86_400_000))).toBe(1);
  expect(await mappings()).toMatchObject([
    { filePath: "manual.md", ...cleared },
    { filePath: "scheduled.md", ...cleared },
  ]);
  expect(await w.sync()).toMatchObject({ pulled: 0, pushed: 0, conflicts: 0 });
  expect(w.show("manual.md")).toBe("incoming change");
  expect(w.show("scheduled.md")).toBe("base two");
  expect(await w.db.select().from(schema.wikiPages).where(eq(schema.wikiPages.orgId, w.orgId))).toHaveLength(0);
}, 20_000);

test("a limited or locked page is skipped on every run and its conflicts and body cannot be read through sync", async () => {
  const w = await workspace();
  const privatePage = await w.create("Private", "original");
  const locked = await w.create("Lock", "original");
  const limited = await w.create("Limited", "draft");
  const audience = { userIds: [w.userId], roleIds: [] };
  await setWikiPageAudience(w.wiki, w.userId, w.orgId, limited.id, audience);
  await setWikiFolderAudience(w.wiki, w.userId, w.orgId, "Secret", audience, null);
  expect(await w.sync()).toMatchObject({ pushed: 2 });
  await w.edit(privatePage.id, "changed");
  await w.remote({ "private.md": "git", "Secret/Other.md": "not for import" });
  expect(await w.sync()).toMatchObject({ pulled: 0, pushed: 0, conflicts: 1 });
  const prior = await w.detail();
  await setWikiPageAudience(w.wiki, w.userId, w.orgId, privatePage.id, audience);
  await w.edit(privatePage.id, "private content");
  await w.edit(locked.id, "unpublished");
  await setWikiPageLock(w.wiki, w.userId, w.orgId, locked.id, true);
  expect(await w.saved()).toMatchObject({ pendingCount: 0, conflicts: [] });
  await expect(w.resolve(prior, "git")).rejects.toMatchObject({ code: "wiki.git_conflict_missing" });
  await expect(getWikiGitConflict(w.deps, w.userId, w.orgId, prior.id)).rejects.toMatchObject({
    code: "wiki.git_conflict_missing",
  });
  expect(await w.sync()).toMatchObject({ pulled: 0, pushed: 0, conflicts: 0 });
  expect(w.show("private.md")).toBe("git");
  expect(w.show("lock.md")).toBe("original");
  expect((await w.page(privatePage.id)).body).toBe("private content");
  await expect(w.page("other")).rejects.toThrow();
}, 20_000);

test("a rejected push remains pending, a successful retry does not repeat the merge, and a late lock stops publishing", async () => {
  const w = await workspace();
  const first = await w.create("Draft", "1\n2\n3");
  await w.sync();
  await w.edit(first.id, "a\n2\n3");
  await w.remote({ "draft.md": "1\n2\nc" });
  const open = w.deps.withRepository;
  if (!open) throw new Error("Missing Git repository");
  const beforePush = (action: () => Promise<unknown>) => {
    w.deps.withRepository = (target, use) =>
      open(target, (repo) =>
        use({
          ...repo,
          publish: (changes, check) =>
            repo.publish(changes, async () => {
              await action();
              await check();
            }),
        }),
      );
  };
  beforePush(() => w.remote({ "another.md": "another contribution" }));
  await expect(w.sync()).rejects.toMatchObject({ code: "wiki.git_push_failed" });
  expect(await w.saved()).toMatchObject({ pendingCount: 1, lastError: "wiki.git_push_failed", running: false });
  expect((await w.page(first.id)).body).toBe("a\n2\nc");
  expect(w.show("draft.md")).toBe("1\n2\nc");
  w.deps.withRepository = open;
  expect(await w.sync()).toMatchObject({ pushed: 1, pulled: 1, conflicts: 0 });
  expect(w.show("draft.md")).toBe("a\n2\nc");
  await w.edit(first.id, "changed again");
  beforePush(() => setWikiPageLock(w.wiki, w.userId, w.orgId, first.id, true));
  await expect(w.sync()).rejects.toMatchObject({ code: "wiki.git_page_changed" });
  expect(w.show("draft.md")).toBe("a\n2\nc");
}, 20_000);

test("the worker honors the interval, prevents overlapping runs, respects manual-only sync, and backs off on errors", async () => {
  const w = await workspace();
  const scheduled = () => runDueWikiGitSyncs(w.deps);
  await w.create("Page", "one");
  expect(await scheduled()).toBe(0);
  w.advance(5);
  expect(await scheduled()).toBe(1);
  expect(w.show("page.md")).toBe("one");
  expect(await scheduled()).toBe(0);
  w.advance(5);
  const open = w.deps.withRepository;
  if (!open) throw new Error("Missing Git repository");
  w.deps.withRepository = async (target, use) => {
    expect((await w.saved())?.running).toBe(true);
    await expect(w.sync()).rejects.toMatchObject({ code: "wiki.git_sync_running" });
    return open(target, use);
  };
  await w.sync();
  w.deps.withRepository = open;
  await setWikiGitSyncEnabled(w.deps, w.userId, w.orgId, false);
  w.advance(10);
  expect(await scheduled()).toBe(0);
  await w.sync();
  await setWikiGitSyncEnabled(w.deps, w.userId, w.orgId, true);
  w.advance(5);
  await w.db
    .update(schema.connectorConnections)
    .set({ revokedAt: new Date() })
    .where(eq(schema.connectorConnections.id, w.connection.id));
  expect(await scheduled()).toBe(0);
  expect(await w.saved()).toMatchObject({ lastError: "wiki.git_auth_required", running: false });
  await w.db
    .update(schema.connectorConnections)
    .set({ revokedAt: null })
    .where(eq(schema.connectorConnections.id, w.connection.id));
  expect(await scheduled()).toBe(0);
  w.advance(5);
  expect(await scheduled()).toBe(1);
  expect(await w.saved()).toMatchObject({ lastError: null });
}, 20_000);

test("an unconnected wiki, a paused sync and disconnect preserve all pages, versions, links and Git files", async () => {
  const w = await workspace();
  const { db, orgId, userId, deps, config } = w;
  const disconnect = () => removeWikiGitSync(deps, userId, orgId);
  const { wikiPages, wikiPageVersions, wikiLinks, wikiGitSyncFiles } = schema;
  const contents = async () => ({
    pages: await db.select().from(wikiPages).where(eq(wikiPages.orgId, orgId)).orderBy(wikiPages.id),
    history: await db
      .select()
      .from(wikiPageVersions)
      .where(eq(wikiPageVersions.orgId, orgId))
      .orderBy(wikiPageVersions.id),
    links: await db.select().from(wikiLinks).where(eq(wikiLinks.orgId, orgId)).orderBy(wikiLinks.id),
  });
  await disconnect();
  await w.create("Handbook", "Reference");
  const draft = await w.create("Notes", "Original");
  await w.edit(draft.id, "See [[Handbook]]");
  const before = await contents();
  expect(before.history.length).toBeGreaterThan(2);
  expect(before.links).toHaveLength(1);
  await w.remote({ "notes.md": "Different notes", "handbook.md": "Reference" });
  w.advance(60);
  expect(await runDueWikiGitSyncs(deps)).toBe(0);
  expect(await w.saved()).toBeNull();
  expect(await contents()).toEqual(before);
  await configureWikiGitSync(deps, userId, orgId, config);
  expect(await w.sync()).toMatchObject({ conflicts: 1, pulled: 0, pushed: 0 });
  expect(await contents()).toEqual(before);
  await setWikiGitSyncEnabled(deps, userId, orgId, false);
  await w.remote({ "handbook.md": "Edited in Git" });
  w.advance(60);
  expect(await runDueWikiGitSyncs(deps)).toBe(0);
  expect(await contents()).toEqual(before);
  await disconnect();
  expect(await w.saved()).toBeNull();
  expect(await db.select().from(wikiGitSyncFiles).where(eq(wikiGitSyncFiles.orgId, orgId))).toHaveLength(0);
  await expect(w.sync()).rejects.toMatchObject({ code: "wiki.git_sync_missing" });
  w.advance(60);
  expect(await runDueWikiGitSyncs(deps)).toBe(0);
  expect(await contents()).toEqual(before);
  expect(w.show("notes.md")).toBe("Different notes");
  expect(w.show("handbook.md")).toBe("Edited in Git");
}, 20_000);

test("a workspace reset stops Git, erases the comparison and keeps the team account and repository", async () => {
  const w = await workspace();
  const { db, orgId, userId, deps, config } = w;
  const { connectorConnections, wikiGitSyncFiles, wikiPages } = schema;
  const page = await w.create("Guide", "common");
  await w.sync();
  await w.edit(page.id, "wiki edit");
  await w.remote({ "guide.md": "Git edit" });
  expect(await w.sync()).toMatchObject({ conflicts: 1 });
  expect(await w.detail()).toMatchObject({ baseBody: "common", gitBody: "Git edit" });

  // The reset can be waiting on its job while a run is fetching the branch.
  const open = deps.withRepository;
  if (!open) throw new Error("Missing Git repository");
  let opens = 0;
  deps.withRepository = (target, use) =>
    open(target, async (repo) => {
      opens++;
      await requestReset(db, userId, orgId);
      return use(repo);
    });
  await w.remote({ "later.md": "new in Git" });
  await expect(w.sync()).rejects.toMatchObject({ code: "org.resetting" });
  await expect(w.page("later")).rejects.toThrow();
  await expect(configureWikiGitSync(deps, userId, orgId, config)).rejects.toMatchObject({ code: "org.resetting" });
  w.advance(60);
  expect(await runDueWikiGitSyncs(deps)).toBe(0);
  expect(opens).toBe(1);

  expect(await resetWorkspace({ db, pubsub: f.pubsub, artifacts: f.artifactDeps }, orgId)).toBe(true);
  expect(await w.saved()).toBeNull();
  expect(await db.select().from(wikiGitSyncFiles).where(eq(wikiGitSyncFiles.orgId, orgId))).toHaveLength(0);
  expect(await db.select().from(connectorConnections).where(eq(connectorConnections.id, w.connection.id))).toHaveLength(
    1,
  );
  w.advance(60);
  expect(await runDueWikiGitSyncs(deps)).toBe(0);
  expect(opens).toBe(1);
  expect(await db.select().from(wikiPages).where(eq(wikiPages.orgId, orgId))).toHaveLength(0);
  expect(w.show("guide.md")).toBe("Git edit");
  expect(w.show("later.md")).toBe("new in Git");
}, 30_000);

test("a team reconnect on the same host preserves mappings without redirecting sync to a different server", async () => {
  const w = await workspace();
  await w.create("Draft", "body");
  await w.sync();
  await createApiKeyConnection(w.deps.connectors, w.userId, w.orgId, { ...w.key, personal: true });
  expect((await w.saved())?.connectionId).toBe(w.connection.id);
  const refreshed = await createApiKeyConnection(w.deps.connectors, w.userId, w.orgId, w.key);
  expect(refreshed.id).not.toBe(w.connection.id);
  expect((await w.saved())?.connectionId).toBe(refreshed.id);
  expect(await w.sync()).toMatchObject({ pushed: 0, pulled: 0, conflicts: 0 });
  await createApiKeyConnection(
    { ...w.deps.connectors, resolveHost: async () => ["93.184.216.34"] },
    w.userId,
    w.orgId,
    { ...w.key, serverUrl: "https://git.example.com" },
  );
  expect((await w.saved())?.connectionId).toBe(refreshed.id);
  await expect(w.sync()).rejects.toMatchObject({ code: "wiki.git_auth_required" });
}, 20_000);
