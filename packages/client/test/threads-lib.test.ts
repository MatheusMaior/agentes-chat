import { describe, expect, test } from "bun:test";
import { type CodingTask, type ConversationCodingTask, openConversationThreads } from "../src/code/coding";
import type { Message, ThreadInfo } from "../src/index";
import {
  excludedRuns,
  hasThreadWork,
  hiddenByThreads,
  moveEdge,
  opensInConversation,
  pickRow,
  type RangeSelection,
  selectionInfo,
  selectionOf,
  stepEdge,
  stopThreadWork,
  suggestRange,
  threadAnchor,
  threadMessageCount,
  threadStartOf,
  threadStatus,
  threadTitle,
  timeSpan,
} from "../src/lib/threads";

const at = (minute: number) => new Date(2026, 9, 16, 10, minute).toISOString();
const msg = (id: string, minute: number, extra: Partial<Message> = {}): Message => ({
  id,
  channelId: "c",
  threadId: null,
  author: { type: "person", id: "ana" },
  body: id,
  mentionedAgentIds: [],
  agentRunId: null,
  createdAt: at(minute),
  ...extra,
});
const start = (first: string, last: string, moved = false) => ({
  threadStart: {
    title: "T",
    contextChannelId: "c",
    firstMessageId: first,
    lastMessageId: last,
    count: 2,
    moved,
    movedCount: 0,
  },
});
const thread = (over: Partial<ThreadInfo> = {}): ThreadInfo => ({
  id: "root",
  channelId: "c",
  channelName: "produto",
  channelKind: "channel",
  title: null,
  rootText: "root",
  rootAuthor: { type: "person", id: "ana" },
  state: "open",
  createdBy: "ana",
  closedBy: null,
  closedAt: null,
  archivedBy: null,
  archivedAt: null,
  context: null,
  replyCount: 0,
  lastActivityAt: at(40),
  lastMessage: null,
  participants: [],
  working: false,
  needsYou: false,
  openedByReplyAt: null,
  suggestedResolved: false,
  canManage: true,
  createdAt: at(40),
  ...over,
});

test("open conversations prioritize questions, keep the current thread title and collapse shared tasks", () => {
  const native = [
    thread({ id: "regular", lastActivityAt: at(55) }),
    thread({ id: "done", lastActivityAt: at(54) }),
    thread({ id: "shared", title: "New title" }),
    thread({ id: "hidden", state: "archived" }),
    thread({ id: "closed", state: "closed" }),
    thread({ id: "elsewhere", channelId: "other" }),
  ];
  const task: ConversationCodingTask = {
    id: "first",
    threadId: "shared",
    threadState: "open",
    title: "Old title",
    state: "working",
    agentId: "ada",
  };
  const rows = openConversationThreads(
    native,
    [
      task,
      { ...task, id: "question", state: "waiting", waitingFor: "answer" },
      { ...task, id: "next", state: "completed" },
      { ...task, id: "older", threadId: "off-page" },
      { ...task, id: "archived", threadId: "hidden" },
      { ...task, id: "closed", threadId: "closed" },
      { ...task, id: "other", threadId: "elsewhere" },
      { ...task, id: "done", threadId: "done", state: "completed" },
      { ...task, id: "gone", threadId: "old", threadState: "closed" },
      { ...task, id: "missing", threadId: null },
    ],
    "c",
  );
  expect(rows.map((row) => row.id)).toEqual(["shared", "off-page", "regular", "done"]);
  expect(rows[0]?.task?.id).toBe("question");
  expect(rows[0]?.thread?.title).toBe("New title");
  expect(rows[2]?.task).toBeUndefined();
});

describe("suggestRange (Criar thread a partir daqui)", () => {
  const list = [msg("a", 0), msg("b", 2), msg("c", 5), msg("d", 30), msg("e", 31)];

  test("starts at the clicked message and runs forward until a long pause", () => {
    expect(suggestRange(list, "b")).toEqual({ firstId: "b", lastId: "c", ids: ["b", "c"] });
    expect(suggestRange(list, "d")).toEqual({ firstId: "d", lastId: "e", ids: ["d", "e"] });
  });

  test("a message alone is a range of one; unknown ids give nothing", () => {
    expect(suggestRange([msg("x", 0), msg("y", 40)], "x")?.ids).toEqual(["x"]);
    expect(suggestRange(list, "nope")).toBeNull();
  });

  test("skips replies, unsent messages and thread markers, and stops at the cap", () => {
    const mixed = [
      msg("a", 0),
      msg("reply", 1, { threadId: "a" }),
      msg("local", 1, { local: "pending" }),
      msg("marker", 2, { meta: start("a", "a") }),
      msg("b", 3),
      msg("c", 4),
    ];
    expect(suggestRange(mixed, "a")?.ids).toEqual(["a", "b", "c"]);
    expect(suggestRange(mixed, "a", { max: 2 })?.ids).toEqual(["a", "b"]);
  });
});

describe("timeSpan", () => {
  test("same day: one clock range; one instant: one time", () => {
    expect(timeSpan("pt-BR", at(2), at(31))).toBe("10:02–10:31");
    expect(timeSpan("pt-BR", at(2), at(2))).toBe("10:02");
  });
  test("across days: both dates", () => {
    const next = new Date(2026, 9, 17, 9, 0).toISOString();
    const label = timeSpan("pt-BR", at(2), next);
    expect(label).toContain("10:02");
    expect(label).toContain("09:00");
    expect(label).toContain(" – ");
  });
});

describe("the selection of Ajustar trecho", () => {
  const list = ["a", "b", "c", "d", "e", "f"].map((id, i) => msg(id, i));
  const sel: RangeSelection = { a: "b", b: "d", excluded: new Set(["c"]) };

  test("counts what is in, from the first to the last included", () => {
    const info = selectionInfo(list, sel);
    expect(info.range.map((m) => m.id)).toEqual(["b", "c", "d"]);
    expect(info.count).toBe(2);
    expect(info.left.map((m) => m.id)).toEqual(["c"]);
    expect([info.from, info.to]).toEqual([at(1), at(3)]);
  });

  test("a tap outside extends the range; inside toggles the row", () => {
    expect(pickRow(list, sel, "a").a).toBe("a");
    expect(pickRow(list, sel, "f").b).toBe("f");
    expect([...pickRow(list, sel, "c").excluded]).toEqual([]);
    expect([...pickRow(list, sel, "d").excluded].sort()).toEqual(["c", "d"]);
  });

  test("edges never cross, and exclusions that fall out are dropped", () => {
    expect(moveEdge(list, sel, "a", "e").a).toBe("d");
    expect(moveEdge(list, sel, "b", "a").b).toBe("b");
    const moved = moveEdge(list, sel, "a", "d");
    expect(moved.a).toBe("d");
    expect([...moved.excluded]).toEqual([]);
    expect(stepEdge(list, sel, "a", -1).a).toBe("a");
    expect(stepEdge(list, sel, "b", 1).b).toBe("e");
    expect(stepEdge(list, { ...sel, a: "a" }, "a", -1).a).toBe("a");
  });

  test("rows left out in a row collapse under the first one", () => {
    const wide: RangeSelection = { a: "a", b: "f", excluded: new Set(["b", "c", "e"]) };
    const runs = excludedRuns(list, wide);
    expect([...runs.heads.keys()]).toEqual(["b", "e"]);
    expect(runs.heads.get("b")?.map((m) => m.id)).toEqual(["b", "c"]);
    expect([...runs.hidden]).toEqual(["c"]);
    // Opened by the person: shown as rows again.
    expect(excludedRuns(list, wide, new Set(["b", "c"])).heads.has("b")).toBe(false);
  });

  test("starts from the thread's context when its messages are loaded", () => {
    const ctx = {
      channelId: "c",
      firstMessageId: "b",
      lastMessageId: "e",
      excludedMessageIds: ["c", "z"],
      moved: false,
      count: 3,
    };
    const s = selectionOf(list, ctx);
    expect(s && [s.a, s.b, [...s.excluded]]).toEqual(["b", "e", ["c"]]);
    expect(selectionOf(list.slice(3), ctx)).toBeNull();
  });
});

describe("what the channel shows", () => {
  const list = [msg("a", 0), msg("b", 1), msg("c", 2), msg("root", 3, { meta: start("a", "c") }), msg("d", 4)];
  const ctx = {
    channelId: "c",
    firstMessageId: "a",
    lastMessageId: "c",
    excludedMessageIds: ["b"],
    moved: false,
    count: 2,
  };

  test("closed and archived threads hide their replies; archived roots and range replies too", () => {
    const hidden = hiddenByThreads(
      [thread({ id: "x", state: "closed" }), thread({ id: "y", state: "archived" })],
      [...list, msg("x", 5), msg("y", 6)],
    );
    expect(hidden(msg("r1", 7, { threadId: "x" }))).toBe(true);
    expect(hidden(msg("x", 5))).toBe(false);
    expect(hidden(msg("y", 6))).toBe(true);
    expect(hidden(msg("r2", 8, { threadId: "root" }))).toBe(true);
    expect(hidden(msg("d", 4))).toBe(false);
  });

  test("markers, status and counts", () => {
    expect(threadStartOf(list[3]?.meta)?.firstMessageId).toBe("a");
    expect(threadStartOf({ threadStart: { title: "x" } })).toBeNull();
    expect(threadStatus(thread({ needsYou: true, working: true }))).toBe("needsYou");
    expect(threadStatus(thread({ working: true }))).toBe("working");
    expect(threadStatus(thread({ state: "archived", needsYou: true }))).toBe("archived");
    expect(threadMessageCount(thread({ replyCount: 3 }))).toBe(4);
    expect(threadMessageCount(thread({ replyCount: 3, context: ctx }))).toBe(5);
    expect(threadMessageCount(thread({ replyCount: 5, context: { ...ctx, moved: true } }))).toBe(5);
  });
});

describe("where a thread opens", () => {
  test("a channel's and a DM's in their conversation; a mission's, a task's and a file's on their own screen", () => {
    expect(opensInConversation(thread())).toBe(true);
    expect(opensInConversation(thread({ channelKind: "dm" }))).toBe(true);
    const mission = { id: "mi", agentId: "a", status: "active" as const, planDone: 0, planTotal: 2, waitingYou: 0 };
    expect(opensInConversation(thread({ mission }))).toBe(false);
    for (const channelKind of ["task", "file", "code"] as const)
      expect(opensInConversation(thread({ channelKind }))).toBe(false);
  });

  test("the conversation beside it opens at its root, at its range while that is there, at its end when archived", () => {
    expect(threadAnchor(thread())).toBe("root");
    const context = {
      channelId: "c",
      firstMessageId: "a",
      lastMessageId: "b",
      excludedMessageIds: [],
      moved: false,
      count: 2,
    };
    expect(threadAnchor(thread({ context }))).toBe("a");
    expect(threadAnchor(thread({ context: { ...context, moved: true } }))).toBe("root");
    expect(threadAnchor(thread({ context: { ...context, channelId: "other" } }))).toBe("root");
    expect(threadAnchor(thread({ state: "closed" }))).toBe("root");
    expect(threadAnchor(thread({ state: "archived" }))).toBeNull();
  });
});

describe("a thread's work, as the task manager lists it", () => {
  const task: ConversationCodingTask = { id: "code", agentId: "ada", threadId: "root", state: "working" };
  const stopApi = (result: CodingTask["state"] = "stopped") => {
    const stopped: string[] = [];
    const api: Parameters<typeof stopThreadWork>[0] = {
      agents: {
        activeRuns: async () => [],
        cancelRun: async (_, id) => {
          stopped.push(id);
        },
      },
      code: {
        conversationTasks: async () => [task],
        act: async (org, id, { action }) => {
          stopped.push([org, action, id].join("/"));
          return {
            id,
            threadId: "root",
            state: result,
            provider: "t3",
            title: "Checkout",
            project: "Shop",
            text: null,
            url: null,
            prUrl: null,
            prState: null,
            ci: null,
            canControl: true,
            updatedAt: at(42),
          };
        },
      },
    };
    return { api, stopped };
  };

  test("stopping the thread leaves a channel run on the same root alone", async () => {
    const stopped: string[] = [];
    const active = {
      agentId: "ada",
      channelId: "c",
      threadId: "root",
      triggerMessageId: "root",
      status: "running",
    } as const;
    const done = await stopThreadWork(
      {
        code: { ...stopApi().api.code, conversationTasks: async () => [] },
        agents: {
          activeRuns: async () => [
            { ...active, runId: "channel", replyInThread: false },
            { ...active, runId: "under-root", replyInThread: true },
            { ...active, runId: "under-root", replyInThread: true },
            { ...active, runId: "elsewhere", channelId: "other" },
            { ...active, runId: "inside", triggerMessageId: "reply", replyInThread: false },
          ],
          cancelRun: async (_org, id) => {
            stopped.push(id);
          },
        },
      },
      "org",
      [thread({ working: true })],
    );
    expect(done).toBe(true);
    expect(stopped).toEqual(["under-root", "inside"]);
  });

  test("a stop reads each selected channel once and stops only its selected coding sessions, once each", async () => {
    const { api, stopped } = stopApi();
    const read: string[] = [];
    api.code.conversationTasks = async (_, channel) => {
      read.push(channel);
      return channel === "c"
        ? [
            task,
            task,
            { ...task, id: "question", state: "waiting" },
            { ...task, id: "another", threadId: "other" },
            { ...task, id: "done", state: "completed" },
            { ...task, id: "unbound", threadId: null },
          ]
        : [{ ...task, id: "unrelated" }];
    };
    const root = thread({ working: true });
    expect(await stopThreadWork(api, "org", [root, root, thread({ id: "other", channelId: "d", wait: "input" })])).toBe(
      true,
    );
    expect(read).toEqual(["c", "d"]);
    expect(stopped).toEqual(["org/stop/code", "org/stop/question"]);
  });

  test("only a confirmed end lets the close proceed, including an answer that raced the stop", async () => {
    const selected = [thread({ wait: "approval" })];
    for (const state of ["starting", "working", "disconnected", "waiting", "completed", "failed", "stopped"] as const) {
      const { api } = stopApi(state);
      expect(await stopThreadWork(api, "org", selected)).toBe(["completed", "failed", "stopped"].includes(state));
    }
    const { api, stopped } = stopApi();
    api.code.conversationTasks = async () => [{ ...task, state: "starting" }];
    expect(await stopThreadWork(api, "org", selected)).toBe(false);
    expect(stopped).toEqual([]);
  });

  test("a failed lookup, denied stop or unconfirmed agent cancellation prevents closing", async () => {
    const selected = [thread({ working: true })];
    const { api } = stopApi();
    const denied = async () => {
      throw new Error("refused");
    };
    api.code.act = denied;
    expect(await stopThreadWork(api, "org", selected)).toBe(false);
    api.code.conversationTasks = denied;
    expect(await stopThreadWork(api, "org", selected)).toBe(false);
    api.code.conversationTasks = async () => [];
    api.agents.activeRuns = async () => [
      { runId: "run", agentId: "ada", channelId: "c", threadId: "root", status: "running" },
    ];
    api.agents.cancelRun = denied;
    expect(await stopThreadWork(api, "org", selected)).toBe(false);
    api.agents.activeRuns = async () => null;
    expect(await stopThreadWork(api, "org", selected)).toBe(false);
    expect(await stopThreadWork(api, "org", [thread()])).toBe(true);
  });

  test("a run at it or one waiting (approval, answer, computer, line) is work that closing asks about", () => {
    expect(hasThreadWork({ working: true, wait: null })).toBe(true);
    expect(hasThreadWork({ working: false, wait: "input" })).toBe(true);
    expect(hasThreadWork({ working: false, wait: "approval" })).toBe(true);
    expect(hasThreadWork({ working: false, wait: null })).toBe(false);
    expect(hasThreadWork({ working: false })).toBe(false);
  });
});

describe("threadTitle", () => {
  const names: Record<string, string> = { ada: "Ada", joao: "João" };
  const nameOf = (handle: string) => names[handle.toLowerCase()];
  test("its mentions by the names they stand for, as the message shows them; unknown handles and emails as typed", () => {
    const thread = { title: null, rootText: "@ada login answers 401. **@Joao** and @someone, mail walter@example.com" };
    expect(threadTitle(thread, nameOf)).toBe("@Ada login answers 401. @João and @someone, mail walter@example.com");
    // Without names: as written, the text the title is edited from.
    expect(threadTitle(thread)).toBe("@ada login answers 401. @Joao and @someone, mail walter@example.com");
    expect(threadTitle({ title: "Ask @ada", rootText: "x" }, nameOf)).toBe("Ask @Ada");
  });
});
