import { describe, expect, test } from "bun:test";
import {
  type CodeSession,
  type CodingProvider,
  codingProgressText,
  openConversationThreads,
} from "@agenteschat/client";
import {
  codingAddress,
  codingContext,
  codingEntry,
  codingExampleApp,
  codingRequest,
  codingResume,
  codingRoot,
  codingStatus,
  folderEntries,
  isLocalRepo,
  openThreadLine,
  sessionBranch,
  sessionChatHref,
  sessionDiffHref,
  sessionFileHref,
  sessionFolderHref,
  sessionStateKey,
  sessionsByRepo,
  shortBranch,
  splitPath,
  statWords,
} from "../../src/features/coding/logic";
import { message, thread, translator } from "./fixtures";

describe("coding details in a conversation", () => {
  const root = {
    id: "root",
    channelId: "main",
    threadId: null,
    author: { type: "agent" as const, id: "dev" },
    body: "Fix the cart",
    meta: { codingTask: { id: "first" } },
  };

  test("only a persisted agent root can name a session in the native thread header", () => {
    const update = { ...root, id: "reply", threadId: root.id, meta: { codingUpdate: { id: "first" } } };
    const work = codingRoot(
      [
        root,
        update,
        { ...root, id: "another-thread" },
        { ...root, channelId: "other", meta: { codingTask: { id: "foreign" } } },
        { ...root, author: { type: "person", id: "test" }, meta: { codingTask: { id: "spoof" } } },
        { ...root, local: "pending", meta: { codingTask: { id: "pending" } } },
      ],
      "main",
      root.id,
    );
    expect(work).toEqual({ id: "first", threadId: root.id, agentId: "dev", requestId: null });
    expect(codingRoot([update], "main", root.id)).toBeNull();
    expect(codingRoot([root], "other", root.id)).toBeNull();
    expect(codingRoot([{ ...root, local: "pending" }], "main", root.id)).toBeNull();
    expect(codingRoot([{ ...root, author: { type: "person", id: "me" } }], "main", root.id)).toBeNull();
  });

  test("only quote a cached person's request from this conversation, without its actions or cards", () => {
    const request = message({ id: "asked", channelId: "main", meta: { actionCard: {} }, body: "Fix the cart" });
    const origin = codingRoot(
      [{ ...root, meta: { codingTask: { id: "first", requestId: request.id } } }],
      "main",
      root.id,
    );
    expect(origin?.requestId).toBe(request.id);
    const original = codingRequest(request, "main", origin?.requestId ?? null);
    expect(original?.body).toBe(request.body);
    expect(original?.meta).toBeUndefined();
    expect(codingRequest(request, "other", request.id)).toBeNull();
    expect(codingRequest(request, "main", null)).toBeNull();
    expect(codingRequest(undefined, "main", request.id)).toBeNull();
    expect(codingRequest({ ...request, author: root.author }, "main", request.id)).toBeNull();
    expect(codingRequest({ ...request, threadId: "thread" }, "main", request.id)).toBeNull();
    expect(codingRequest({ ...request, local: "pending" }, "main", request.id)).toBeNull();
  });

  test("a task in an ordinary thread keeps its own details, even when several tasks share a discussion", () => {
    const task = { ...root, id: "reply", threadId: root.id, meta: { codingTask: { id: "second" } } };
    expect(codingRoot([{ ...root, meta: {} }, task], "main", root.id)).toBeNull();
    expect(codingRoot([root, task], "main", root.id)).toBeNull();
    expect(codingRoot([task, root], "main", root.id)).toBeNull();
  });

  test("a working subtitle names the agent and app, and a reader is never asked for permission", async () => {
    const t = await translator("pt-BR");
    const task = { provider: "t3", state: "working", text: null, canControl: true } as const;
    expect(codingStatus(t, task, false, "Ada")).toBe(t("coding.workingIn", { agent: "Ada", app: "T3 Code" }));
    const permission = { ...task, state: "waiting", provider: "orca" } as const;
    const waiting = ["Orca", t("coding.inApp")].join(" · ");
    expect(codingStatus(t, permission, false)).toBe(t("coding.needsApp", { app: "Orca" }));
    expect(codingStatus(t, permission, true)).toBe(waiting);
    expect(codingStatus(t, { ...permission, canControl: false }, false)).toBe(waiting);
    expect(codingStatus(t, { ...permission, text: "Include guests?" }, false)).toBe(
      ["Orca", t("threads.status.needsYou")].join(" · "),
    );
    expect(codingStatus(t, { ...task, state: "disconnected" }, false)).toContain(t("coding.disconnected"));
  });

  test("the question leads to the native reply only for a reader who can answer", () => {
    const task = { state: "waiting", canControl: true, threadId: "root", text: "Include **guest carts**?" } as const;
    expect(codingEntry(task, true, false, 3)).toMatchObject({
      action: "question.answer",
      signal: { kind: "answer", key: "threads.status.needsYou", icon: "comment", color: "amberInk" },
      replies: 3,
    });
    expect(JSON.stringify(codingEntry(task, true, false, 3))).not.toContain("guest carts");
    expect(codingEntry(task, false, false, 3)).toMatchObject({ action: "coding.details", replies: undefined });
    expect(codingEntry(task, true, true, 3)).toMatchObject({
      action: "coding.openThread",
      signal: { key: "coding.waiting" },
      replies: 3,
    });
    expect(codingEntry({ ...task, canControl: false }, true, false, 3).action).toBe("coding.openThread");
    expect(codingEntry({ ...task, text: null }, true, false, 3)).toMatchObject({
      action: "coding.openThread",
      signal: { kind: "app", key: "coding.reviewInApp" },
    });
    expect(codingEntry({ ...task, waitingFor: "approval" }, true, false)).toMatchObject({
      action: "coding.openThread",
      signal: { icon: "shield", key: "work.line.waitingApproval" },
    });
    expect(codingEntry({ ...task, state: "completed" }, true, false, 3)).toMatchObject({
      action: "coding.openThread",
      replies: 3,
    });
    expect(codingEntry(undefined, true, false, 3)).toMatchObject({
      action: "coding.openThread",
      replies: 3,
    });
    expect(codingEntry(undefined, true, false, 0).replies).toBeUndefined();
    expect(codingEntry({ ...task, state: "completed", text: "Done" }, false, false)).toMatchObject({
      action: "coding.details",
    });
  });

  test("only the open thread shows the latest working line and it disappears once a reply says it", () => {
    const task = { state: "working", title: "Fix checkout", text: "Testing **guest** checkout." } as const;
    expect(codingEntry(task, true, false).signal).toMatchObject({ icon: "code", color: "info" });
    expect(JSON.stringify(codingEntry(task, true, false))).not.toContain("checkout");
    expect(codingProgressText(task, [])).toBe("Testing guest checkout.");
    expect(codingProgressText(task, [{ body: "Testing guest checkout." }])).toBeNull();
    expect(codingProgressText({ ...task, text: ` ${task.title} ` }, [])).toBeNull();
    expect(codingProgressText({ ...task, state: "waiting" }, [])).toBeNull();
    expect(codingProgressText({ ...task, text: null }, [])).toBeNull();
    expect(codingProgressText({ ...task, text: "a".repeat(130) }, [])).toHaveLength(110);
  });

  test("failures stand out, and release checks take precedence over an open PR", () => {
    expect(codingEntry({ state: "failed" }, true, false)).toMatchObject({
      action: "coding.openThread",
      signal: { color: "danger", kind: "failed" },
    });
    const pr = { state: "completed", prState: "open" } as const;
    expect(codingEntry(pr, true, false).signal?.icon).toBe("gitPull");
    expect(codingEntry({ ...pr, ci: "failed" }, true, true)).toMatchObject({
      signal: { color: "danger", key: "coding.ci.failed" },
      action: "coding.openThread",
    });
    expect(codingEntry({ ...pr, ci: "pending" }, true, false).signal?.kind).toBe("ciPending");
  });

  test("open threads retain ordinary conversations and use neutral coding statuses for shared summaries", async () => {
    const t = await translator("pt-BR");
    const task = {
      id: "task",
      threadId: "cart",
      title: "Original",
      provider: "t3",
      agentId: "ada",
      state: "waiting",
      waitingFor: "answer",
    } as const;
    const rows = openConversationThreads(
      [
        thread({ id: "closed", state: "closed" }),
        thread({ id: "chat", title: "Plans" }),
        thread({ id: "cart", title: "Cart" }),
      ],
      [
        { ...task, id: "old", threadId: "closed" },
        {
          ...task,
          id: "pdf",
          threadId: "receipts",
          threadState: "open",
          title: "PDF",
          provider: "orca",
          state: "working",
        },
        task,
      ],
      "c1",
    );
    expect(rows.map((row) => row.id)).toEqual(["cart", "receipts", "chat"]);
    expect(rows.map((row) => openThreadLine(t, row))).toEqual([
      { label: "Cart", provider: "t3", attention: true, sub: `T3 Code · ${t("coding.waiting")}` },
      { label: "PDF", provider: "orca", attention: false, sub: `Orca · ${t("agentPage.activity.running")}` },
      { label: "Plans", provider: null, attention: false, sub: t("threads.messages", { count: 2 }) },
    ]);
  });

  test("no provider data stays absent, and a measured zero remains visible", () => {
    expect(codingContext({ provider: "t3" }, "en")).toEqual({ branch: null, changes: null, target: null });
    expect(
      codingContext(
        { provider: "orca", branch: " ", targetLabel: null, changes: { additions: 0, deletions: 0 } },
        "en",
      ),
    ).toEqual({ branch: null, target: null, changes: { added: "+0", removed: "−0" } });
  });

  test("returning from a connection keeps the reviewed project only on the same destination", () => {
    const blank = { provider: "t3", connectionId: null, projectId: null } as const;
    const draft = { ...blank, connectionId: "one", projectId: "cart" };
    const team = {
      ...blank,
      computers: [],
      hasComputer: false,
      defaultComputerId: null,
      connections: [
        { id: "one", label: "Engineering" },
        { id: "two", label: "Operations" },
      ],
    };
    expect(codingResume(team, draft)).toEqual(draft);
    expect(codingResume(team, blank)).toEqual(blank);
    const only = { ...team, connections: [{ id: "two", label: "Operations" }] };
    expect(codingResume(only, blank)).toEqual({ ...blank, connectionId: "two" });
    expect(codingResume(only, draft)).toEqual(blank);
    expect(codingResume({ ...team, connections: [] }, draft)).toEqual(blank);
  });

  test("automatic stays selected after adding an app and a concrete example only uses an available target", () => {
    const automatic = { provider: null, connectionId: null, projectId: null };
    const empty = { ...automatic, computers: [], hasComputer: false, defaultComputerId: null, connections: [] };
    expect(codingExampleApp(empty, null)).toBeNull();
    const pc = { ...empty, computers: [{ id: "laptop", label: "Laptop" }] };
    // A computer capable of running commands does not tell us whether the CLI is installed.
    expect(codingExampleApp(pc, null)).toBeNull();
    expect(codingExampleApp(pc, "t3")).toBeNull();
    expect(codingExampleApp(pc, "maestri")).toBeNull();
    const paired = { ...pc, pairings: [{ provider: "maestri" as const, id: "wire", label: "Laptop" }] };
    expect(codingExampleApp(paired, null)).toBe("maestri");
    const blank = { ...automatic, provider: "maestri" as const };
    expect(codingResume(paired, blank)).toEqual({ ...blank, connectionId: "wire" });
    expect(codingResume(paired, { ...blank, connectionId: "old-wire", projectId: "cart" })).toEqual(blank);
    expect(codingResume(paired, { ...blank, connectionId: "laptop", projectId: "cart" })).toEqual(blank);
    const team = { ...pc, connections: [{ id: "team", label: "Work" }] };
    expect(codingExampleApp({ ...team, pairings: paired.pairings }, null)).toBeNull();
    expect(codingResume(team, automatic)).toEqual(automatic);
    expect(codingExampleApp(team, null)).toBe("t3");
    expect(codingExampleApp(team, "orca")).toBe("orca");
    expect(
      codingExampleApp({ ...empty, connections: [{ id: "stale", label: "Old", providers: [] }] }, null),
    ).toBeNull();
  });

  test("the T3 connection guide is only for an empty team address, never a personal connection or supplied URL", () => {
    expect(codingAddress("t3", "", true)).toMatchObject({
      id: "t3",
      label: "T3 Code",
      setup: "coding.t3Setup",
      access: "coding.t3Access",
    });
    expect(codingAddress("t3", "", false)).toBeNull();
    expect(codingAddress("t3", "https://example.com/mcp", true)).toBeNull();
    expect(codingAddress("orca", "", true)).toBeNull();
    expect(codingAddress("other", "", true)).toBeNull();
  });

  test("keep the full branch for copying, localize the counts and distinguish the computer from the connection", () => {
    const branch = "agentes/dev/recalculate-total-after-coupon";
    expect(
      codingContext(
        { provider: "orca", targetLabel: "Desk", branch, changes: { additions: 43_519, deletions: 2_274 } },
        "pt-BR",
      ),
    ).toEqual({
      branch,
      changes: { added: "+43.519", removed: "−2.274" },
      target: { icon: "laptop", label: "coding.computer", name: "Desk" },
    });
    expect(codingContext({ provider: "t3", targetLabel: "Engineering" }, "en").target).toEqual({
      icon: "cloud",
      label: "devices.facts.connection",
      name: "Engineering",
    });
    // A newer server may return an app this version of the phone has not seen yet.
    expect(codingContext({ provider: "new-editor" as CodingProvider, targetLabel: "Remote" }, "en").target?.name).toBe(
      "Remote",
    );
  });
});

const session = (over: Partial<CodeSession> = {}): CodeSession => ({
  id: "s1",
  channelId: "c1",
  rootId: "r1",
  title: "Free shipping in the cart",
  repo: "acme/shop",
  branch: "agent/free-shipping",
  baseBranch: "main",
  baseFrom: null,
  agentId: "a1",
  machineId: "m1",
  worktree: { state: "ready", error: null, errorCode: null },
  local: false,
  pr: null,
  stat: { files: 3, added: 52, removed: 10, at: "2026-11-20T10:00:00Z" },
  plan: null,
  work: "idle",
  createdBy: "u1",
  createdAt: "2026-11-20T09:00:00Z",
  lastAt: "2026-11-20T10:00:00Z",
  ...over,
});

describe("Code's list", () => {
  test("sessions group by project, the project of the newest first, each newest first", () => {
    const groups = sessionsByRepo([
      session({ id: "old", repo: "acme/shop", lastAt: "2026-11-18T10:00:00Z" }),
      session({ id: "api", repo: "acme/api", lastAt: "2026-11-20T11:00:00Z" }),
      session({ id: "new", repo: "acme/shop", lastAt: "2026-11-19T10:00:00Z" }),
      session({ id: "notes", repo: "notes", local: true, lastAt: "2026-11-17T10:00:00Z" }),
    ]);
    expect(groups.map((g) => [g.repo, g.local, g.sessions.map((s) => s.id)])).toEqual([
      ["acme/api", false, ["api"]],
      ["acme/shop", false, ["new", "old"]],
      ["notes", true, ["notes"]],
    ]);
  });

  test("a state in words: an open pull request when idle, waiting on you in the waiting color", () => {
    expect(sessionStateKey(session({ work: "idle", pr: { number: 12, url: null } }))).toEqual({
      key: "codeSessions.state.pr",
      pr: 12,
      waiting: false,
    });
    expect(sessionStateKey(session({ work: "working", pr: { number: 12, url: null } })).key).toBe(
      "codeSessions.state.working",
    );
    expect(sessionStateKey(session({ work: "waiting" }))).toEqual({
      key: "codeSessions.state.waiting",
      pr: null,
      waiting: true,
    });
  });

  test("the change's size only once read and when something changed", () => {
    expect(statWords(session())).toBe("+52 −10");
    expect(statWords(session({ stat: { files: 0, added: 0, removed: 0, at: "2026-11-20T10:00:00Z" } }))).toBeNull();
    expect(statWords(session({ stat: { files: 3, added: 52, removed: 10, at: null } }))).toBeNull();
  });

  test("a project only on the computer is a name with no owner", () => {
    expect(isLocalRepo("notes")).toBe(true);
    expect(isLocalRepo("acme/shop")).toBe(false);
    expect(isLocalRepo("")).toBe(false);
  });
});

describe("a session's screens", () => {
  test("its conversation is its thread; its folders, files and diffs carry their paths encoded", () => {
    expect(sessionChatHref(session())).toBe("/chat/c1?thread=r1");
    expect(sessionFolderHref("s1", "src/app")).toBe("/coding/s1/files?dir=src%2Fapp");
    expect(sessionFileHref("s1", "src/a b.ts")).toBe("/coding/s1/file?path=src%2Fa%20b.ts");
    expect(sessionDiffHref("s1", { scope: "base" })).toBe("/coding/s1/diff?scope=base");
    expect(sessionDiffHref("s1", { scope: "uncommitted", path: "src/cart.ts" })).toBe(
      "/coding/s1/diff?scope=uncommitted&path=src%2Fcart.ts",
    );
    expect(sessionDiffHref("s1", { scope: "commit", sha: "a1b2c3d" })).toBe("/coding/s1/diff?scope=commit&sha=a1b2c3d");
  });

  test("the pill says the branch without its agent's prefix, which the session already names", () => {
    expect(shortBranch("agentes/atlas/free-shipping-3f9a")).toBe("free-shipping-3f9a");
    expect(shortBranch("feature/cart")).toBe("feature/cart");
    expect(shortBranch("main")).toBe("main");
  });

  test("the bars say a branch once its worktree stands, never one that is being prepared or failed", () => {
    expect(sessionBranch(session({ branch: "agentes/atlas/free-shipping-3f9a" }))).toBe("free-shipping-3f9a");
    const failed = { state: "failed", error: "no access", errorCode: "github_access" } as const;
    expect(sessionBranch(session({ worktree: failed }))).toBeNull();
    expect(sessionBranch(session({ worktree: { state: "preparing", error: null, errorCode: null } }))).toBeNull();
    expect(sessionBranch(session({ branch: null }))).toBeNull();
  });

  test("a path reads as its name, then its folder", () => {
    expect(splitPath("src/cart/total.ts")).toEqual({ name: "total.ts", dir: "src/cart" });
    expect(splitPath("README.md")).toEqual({ name: "README.md", dir: "" });
  });

  test("a folder lists its folders once, with how many files they hold, then its files, by name", () => {
    const paths = ["src/b.ts", "src/A.ts", "src/lib/x.ts", "src/lib/y/z.ts", "README.md", "docs/a.md"];
    expect(folderEntries(paths, "")).toEqual({
      folders: [
        { name: "docs", path: "docs", count: 1 },
        { name: "src", path: "src", count: 4 },
      ],
      files: ["README.md"],
    });
    expect(folderEntries(paths, "src")).toEqual({
      folders: [{ name: "lib", path: "src/lib", count: 2 }],
      files: ["src/A.ts", "src/b.ts"],
    });
  });
});
