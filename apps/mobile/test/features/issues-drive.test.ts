import { describe, expect, test } from "bun:test";
import type { Artifact, Issue, IssueColumn } from "@agenteschat/client";
import { githubLinkLabel, isGithubLink } from "@agenteschat/client/lib/github-link";
import { conversationLine, withoutOwnNumber } from "@agenteschat/client/lib/issues";
import {
  cardPreview,
  cardShape,
  driveColumns,
  driveSections,
  gridRows,
  kindKey,
  matchesType,
} from "../../src/features/drive/logic";
import {
  columnChoices,
  columnOfIssue,
  criteriaProgress,
  currentStep,
  dueDateOf,
  isLate,
  issueBoard,
  issueNumberOf,
  issueSections,
  issueState,
  latestPr,
  listState,
  minutesSince,
  passesFilter,
  taskConversationHref,
  taskListSections,
  waitsOnYou,
  workLines,
} from "../../src/features/issues/logic";
import { at, translator } from "./fixtures";

const NOW = new Date(2026, 9, 17, 15, 0);

function issue(over: Partial<Issue> & { number: number }): Issue {
  return {
    id: `i${over.number}`,
    title: `Issue ${over.number}`,
    description: "",
    status: "todo",
    priority: "normal",
    assignees: [],
    labels: [],
    dueDate: null,
    criteria: [],
    createdBy: { type: "person", id: "me" },
    source: { type: "manual" },
    channelId: null,
    pullRequests: [],
    githubUrl: null,
    artifacts: [],
    work: null,
    columnId: null,
    boardRank: 0,
    createdAt: at(60, NOW),
    updatedAt: at(30, NOW),
    ...over,
  };
}

const work = (state: NonNullable<Issue["work"]>["state"], steps: { tool: string; at: string }[] = []) => ({
  agentId: "a1",
  runId: state === "stalled" ? null : "r1",
  state,
  since: at(6, NOW),
  steps,
});

describe("a row's state in the list", () => {
  test("says only what its section doesn't", () => {
    // The section already says these.
    expect(listState(issue({ number: 1 }))).toBeNull();
    expect(listState(issue({ number: 2, status: "in_progress" }))).toBeNull();
    expect(listState(issue({ number: 3, status: "in_review" }))).toBeNull();
    expect(listState(issue({ number: 4, status: "done" }))).toBeNull();
    // What happens inside a section shows.
    expect(listState(issue({ number: 5, status: "in_progress", work: work("running") }))).toBe("running");
    expect(listState(issue({ number: 6, work: work("waiting_input") }))).toBe("waiting");
    expect(listState(issue({ number: 7, status: "in_progress", work: work("stalled") }))).toBe("stalled");
    const pr = [{ number: 212, url: "https://x", openedBy: null }];
    expect(listState(issue({ number: 8, status: "in_review", pullRequests: pr }))).toBe("review");
  });
});

describe("issue state", () => {
  test("follows the run, then the status (no manual 'working')", () => {
    expect(issueState(issue({ number: 1 }))).toBe("todo");
    expect(issueState(issue({ number: 2, status: "in_progress", work: work("running") }))).toBe("running");
    expect(issueState(issue({ number: 3, status: "in_progress", work: work("waiting_input") }))).toBe("waiting");
    expect(issueState(issue({ number: 4, status: "in_progress", work: work("waiting_approval") }))).toBe("waiting");
    expect(issueState(issue({ number: 5, status: "in_progress", work: work("stalled") }))).toBe("stalled");
    expect(issueState(issue({ number: 6, status: "in_review" }))).toBe("review");
    // A run alive on an issue in review still reads as working.
    expect(issueState(issue({ number: 7, status: "in_review", work: work("running") }))).toBe("running");
    expect(issueState(issue({ number: 8, status: "in_progress" }))).toBe("progress");
    expect(issueState(issue({ number: 9, status: "done", work: work("running") }))).toBe("done");
    expect(issueState(issue({ number: 10, status: "canceled" }))).toBe("canceled");
  });

  test("waits on you only while open and the agent waits", () => {
    expect(waitsOnYou(issue({ number: 1, status: "in_progress", work: work("waiting_input") }))).toBe(true);
    expect(waitsOnYou(issue({ number: 2, status: "in_progress", work: work("running") }))).toBe(false);
  });
});

describe("issue filters and sections", () => {
  const list = [
    issue({
      number: 134,
      status: "in_progress",
      priority: "high",
      assignees: [{ type: "agent", id: "a1" }],
      work: work("running"),
    }),
    issue({
      number: 131,
      status: "in_review",
      assignees: [{ type: "agent", id: "a2" }],
      pullRequests: [{ number: 212, url: "https://x", openedBy: null }],
    }),
    issue({
      number: 129,
      status: "in_progress",
      assignees: [{ type: "agent", id: "a3" }],
      work: work("waiting_input"),
    }),
    issue({ number: 127, dueDate: "2026-10-23", assignees: [{ type: "agent", id: "a4" }] }),
    issue({ number: 126, assignees: [{ type: "person", id: "me" }] }),
    issue({ number: 120, status: "done", updatedAt: at(5, NOW) }),
    issue({ number: 119, status: "canceled", updatedAt: at(50, NOW) }),
  ];

  test("each filter", () => {
    const nums = (f: Parameters<typeof passesFilter>[1]) =>
      list.filter((i) => passesFilter(i, f, "me")).map((i) => i.number);
    expect(nums("open")).toEqual([134, 131, 129, 127, 126]);
    expect(nums("mine")).toEqual([129, 126]);
    expect(nums("agents")).toEqual([134, 131, 129, 127]);
    expect(nums("done")).toEqual([120, 119]);
  });

  test("a task several have is mine when I am one of them, and an agent's when one of them is an agent", () => {
    const shared = issue({
      number: 140,
      assignees: [
        { type: "person", id: "u2" },
        { type: "agent", id: "a1" },
        { type: "person", id: "me" },
      ],
    });
    const people = issue({
      number: 141,
      assignees: [
        { type: "person", id: "u2" },
        { type: "person", id: "u3" },
      ],
    });
    expect([shared, people].map((i) => passesFilter(i, "mine", "me"))).toEqual([true, false]);
    expect([shared, people].map((i) => passesFilter(i, "agents", "me"))).toEqual([true, false]);
  });

  test("the board: always four columns in the web's order, what waits first, canceled under Feito", () => {
    const board = issueBoard([
      issue({ number: 1, status: "in_progress" }),
      issue({ number: 2, status: "in_progress", work: work("running") }),
      issue({ number: 3, status: "in_progress", work: work("waiting_input") }),
      issue({ number: 4, status: "canceled" }),
    ]);
    expect(board.map((b) => [b.stage, b.count])).toEqual([
      ["todo", 0],
      ["in_progress", 3],
      ["in_review", 0],
      ["done", 1],
    ]);
    const working = board.find((b) => b.stage === "in_progress");
    expect(working?.groups[0]?.items.map((i) => i.number)).toEqual([3, 2, 1]);
  });

  const shape = (sections: ReturnType<typeof issueSections>) =>
    sections.map((s) => [
      s.key,
      s.count,
      s.showColumns,
      s.groups.map((g) => [g.column?.id ?? null, g.items.map((i) => i.number)]),
    ]);

  test("open tasks by stage: in progress, in review, to do; columns not loaded yet", () => {
    expect(shape(issueSections(list, "open", "me"))).toEqual([
      ["in_progress", 2, false, [[null, [134, 129]]]],
      ["in_review", 1, false, [[null, [131]]]],
      ["todo", 2, false, [[null, [127, 126]]]],
    ]);
  });

  test("closed ones: done, then canceled; empty stages are left out", () => {
    expect(shape(issueSections(list, "done", "me"))).toEqual([
      ["done", 1, false, [[null, [120]]]],
      ["canceled", 1, false, [[null, [119]]]],
    ]);
    expect(issueSections([], "open", "me")).toEqual([]);
  });

  const col = (id: string, stage: IssueColumn["stage"], position: number, name: string | null = null): IssueColumn => ({
    id,
    stage,
    name,
    position,
  });
  const plain = [col("c1", "todo", 0), col("c2", "in_progress", 1), col("c3", "in_review", 2), col("c4", "done", 3)];

  test("one default column per stage: no column names, the board's order inside", () => {
    const tasks = [
      issue({ number: 1, columnId: "c1", boardRank: 3 }),
      issue({ number: 2, columnId: "c1", boardRank: 1 }),
      issue({ number: 3, columnId: "c1", boardRank: 2 }),
    ];
    expect(shape(issueSections(tasks, "open", null, plain))).toEqual([["todo", 3, false, [["c1", [2, 3, 1]]]]]);
  });

  test("a customized stage shows its columns in board order; empty columns are left out", () => {
    const board = [
      col("backlog", "todo", 0, "Backlog"),
      col("week", "todo", 1, "Esta semana"),
      col("idle", "todo", 2, "Algum dia"),
      col("doing", "in_progress", 3),
    ];
    const tasks = [
      issue({ number: 1, columnId: "week", boardRank: 2 }),
      issue({ number: 2, columnId: "backlog" }),
      issue({ number: 3, columnId: "week", boardRank: 1 }),
      // No column, or one of another stage: the stage's first column.
      issue({ number: 4, columnId: null, boardRank: 5 }),
      issue({ number: 5, status: "in_progress", columnId: "backlog" }),
    ];
    expect(shape(issueSections(tasks, "open", null, board))).toEqual([
      ["in_progress", 1, false, [["doing", [5]]]],
      [
        "todo",
        4,
        true,
        [
          ["backlog", [2, 4]],
          ["week", [3, 1]],
        ],
      ],
    ]);
  });

  test('on the board a customized A fazer shows each of its columns, empty ones too, for their "+"', () => {
    const board = [
      col("backlog", "todo", 0, "Backlog"),
      col("week", "todo", 1, "Esta semana"),
      col("doing", "in_progress", 2),
      col("later", "in_progress", 3, "Depois"),
    ];
    const tasks = [
      issue({ number: 1, columnId: "week" }),
      issue({ number: 2, status: "in_progress", columnId: "doing" }),
    ];
    const stages = issueBoard(tasks, board);
    const todo = stages.find((b) => b.stage === "todo");
    expect(todo?.showColumns).toBe(true);
    expect(todo?.groups.map((g) => [g.column?.id, g.items.map((i) => i.number)])).toEqual([
      ["backlog", []],
      ["week", [1]],
    ]);
    // Only A fazer takes a new task in a column: elsewhere an empty column stays out, as in the list.
    expect(stages.find((b) => b.stage === "in_progress")?.groups.map((g) => g.column?.id)).toEqual(["doing"]);
    // The default board: no column names, nothing added.
    expect(issueBoard([], plain).find((b) => b.stage === "todo")).toMatchObject({ showColumns: false, groups: [] });
  });

  test("a single column with its own name counts as customized", () => {
    const board = [col("triage", "todo", 0, "Triagem")];
    expect(issueSections([issue({ number: 1, columnId: "triage" })], "open", null, board)[0]?.showColumns).toBe(true);
  });

  test("the column a task sits in, and the picker's stages", () => {
    const board = [col("a", "todo", 0), col("b", "todo", 1, "Depois"), col("c", "done", 2)];
    expect(columnOfIssue({ columnId: "b", status: "todo" }, board)?.id).toBe("b");
    expect(columnOfIssue({ columnId: "c", status: "todo" }, board)?.id).toBe("a");
    expect(columnOfIssue({ columnId: null, status: "in_review" }, board)).toBeNull();
    expect(columnChoices(board).map((s) => [s.stage, s.columns.map((c) => c.id)])).toEqual([
      ["todo", ["a", "b"]],
      ["done", ["c"]],
    ]);
  });
});

describe("issue row details", () => {
  test("criteria, PR, current step, minutes", () => {
    expect(criteriaProgress(issue({ number: 1 }))).toBeNull();
    expect(
      criteriaProgress(
        issue({
          number: 2,
          criteria: [
            { id: "c1", text: "a", done: true },
            { id: "c2", text: "b", done: false },
          ],
        }),
      ),
    ).toEqual({ done: 1, total: 2 });
    expect(latestPr(issue({ number: 3 }))).toBeNull();
    const w = work("running", [
      { tool: "sentry", at: at(5, NOW) },
      { tool: "read_file", at: at(2, NOW) },
    ]);
    expect(currentStep(w)?.tool).toBe("read_file");
    expect(currentStep({ ...w, state: "stalled" })).toBeNull();
    expect(minutesSince(at(6, NOW), NOW.getTime())).toBe(6);
    expect(minutesSince(at(-3, NOW), NOW.getTime())).toBe(0);
  });

  test("the work card's steps: the same words in a row once with how many, refused or waiting never 'Rodou'", async () => {
    const pt = await translator("pt-BR");
    const en = await translator("en");
    const check = (detail: string, minutes: number, outcome?: "refused" | "waiting") => ({
      tool: "permission_prompt",
      detail,
      at: at(minutes, NOW),
      ...(outcome ? { outcome } : {}),
    });
    const steps = [
      check("Run the unit tests", 6),
      check("Run the unit tests", 5),
      check("Run the unit tests", 4),
      check("rm /etc/agentes", 3, "refused"),
      { tool: "update_issue", detail: "#129", at: at(2, NOW) },
    ];
    // The last one goes on while the run works ("…").
    expect(workLines(pt, steps, true).map((l) => [l.text, l.step.at, l.last, l.going])).toEqual([
      ["Rodou: Run the unit tests ×3", at(4, NOW), false, false],
      ["Recusado: rm /etc/agentes", at(3, NOW), false, false],
      ["Atualizou uma tarefa · #129…", at(2, NOW), true, true],
    ]);
    expect(workLines(en, steps, false).map((l) => l.text)).toEqual([
      "Ran: Run the unit tests ×3",
      "Refused: rm /etc/agentes",
      "Updated a task · #129",
    ]);
    // One waiting on a person isn't going on by itself: its words without "…".
    expect(workLines(pt, [check("npm publish", 1, "waiting")], true).map((l) => l.text)).toEqual([
      "Rodando: npm publish",
    ]);
    // On #129 the card drops the task's own number, as the web's does; another task's number stays.
    const on = (n: number) =>
      workLines(
        en,
        steps.map((s) => withoutOwnNumber(s, n)),
        false,
      ).at(-1)?.text;
    expect(on(129)).toBe("Updated a task");
    expect(on(130)).toBe("Updated a task · #129");
    expect(await read("issues/IssueScreen.tsx")).toContain(
      "shownSteps(w.steps).map((s) => withoutOwnNumber(s, i.number))",
    );
  });

  test("late only while open", () => {
    expect(isLate(issue({ number: 1, dueDate: "2026-10-16" }), NOW)).toBe(true);
    expect(isLate(issue({ number: 2, dueDate: "2026-10-17" }), NOW)).toBe(false);
    expect(isLate(issue({ number: 3, dueDate: "2026-10-16", status: "done" }), NOW)).toBe(false);
  });

  test("due choices (Saturday 17 Oct 2026)", () => {
    expect(dueDateOf("none", NOW)).toBeNull();
    expect(dueDateOf("today", NOW)).toBe("2026-10-17");
    expect(dueDateOf("tomorrow", NOW)).toBe("2026-10-18");
    expect(dueDateOf("friday", NOW)).toBe("2026-10-23");
    expect(dueDateOf("friday", new Date(2026, 9, 23, 9))).toBe("2026-10-30");
    expect(dueDateOf("friday", new Date(2026, 9, 21, 9))).toBe("2026-10-23");
    expect(dueDateOf("nextWeek", NOW)).toBe("2026-10-24");
  });

  test("Conversar: the task's own conversation, at a message when one is named", () => {
    const at = { channelId: "c1", rootId: "r1" };
    expect(taskConversationHref(at)).toBe("/chat/c1?thread=r1");
    expect(taskConversationHref(at, "m1")).toBe("/chat/c1?thread=r1&m=m1");
  });

  test("the conversation line: nothing until someone writes, then who, how many, working or when", () => {
    expect(conversationLine(issue({ number: 1 }))).toBeNull();
    const quiet = { channelId: "c1", rootId: "r1", count: 0, lastAt: null, participants: [], working: false };
    expect(conversationLine(issue({ number: 2, conversation: quiet }))).toBeNull();
    const people = ["u1", "u2", "u3", "u4"].map((id) => ({ type: "person" as const, id }));
    const busy = { ...quiet, count: 6, lastAt: "2026-11-04T10:00:00.000Z", participants: people, working: true };
    expect(conversationLine(issue({ number: 3, conversation: busy }))).toEqual({
      count: 6,
      people: people.slice(0, 3),
      working: true,
      lastAt: "2026-11-04T10:00:00.000Z",
    });
  });

  test("route numbers", () => {
    expect(issueNumberOf("134")).toBe(134);
    expect(issueNumberOf("0")).toBeNull();
    expect(issueNumberOf("12a")).toBeNull();
    expect(issueNumberOf(undefined)).toBeNull();
  });
});

function artifact(over: Partial<Artifact> & { id: string }): Artifact {
  return {
    kind: "document",
    title: "Doc",
    version: 1,
    channelId: null,
    threadId: null,
    createdBy: { type: "agent", id: "a1" },
    updatedBy: { type: "agent", id: "a1" },
    createdAt: at(60, NOW),
    updatedAt: at(60, NOW),
    canEdit: false,
    untrusted: false,
    audience: { kind: "workspace" },
    ...over,
  };
}

describe("drive", () => {
  test("types by kind and, for uploads, by name", () => {
    const png = artifact({ id: "1", kind: "file", title: "home.png" });
    const pdf = artifact({ id: "2", kind: "file", title: "contrato.pdf" });
    const csv = artifact({ id: "3", kind: "file", title: "vendas.csv" });
    const doc = artifact({ id: "4" });
    const diff = artifact({ id: "5", kind: "diff" });
    const table = artifact({ id: "6", kind: "table" });
    const all = [png, pdf, csv, doc, diff, table];
    const ids = (t: Parameters<typeof matchesType>[1]) => all.filter((a) => matchesType(a, t)).map((a) => a.id);
    expect(ids("all")).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(ids("documents")).toEqual(["2", "4"]);
    expect(ids("images")).toEqual(["1"]);
    expect(ids("tables")).toEqual(["3", "6"]);
    expect(ids("diffs")).toEqual(["5"]);
    expect(cardShape(png)).toBe("image");
    expect(cardShape(pdf)).toBe("file");
    expect(cardShape(artifact({ id: "7", kind: "diagram" }))).toBe("file");
    expect(kindKey(pdf)).toBe("document");
    expect(kindKey(artifact({ id: "8", kind: "file", title: "x.zip" }))).toBe("file");
  });

  test("sections: today, this week, then by month, newest first", () => {
    const list = [
      artifact({ id: "old", updatedAt: new Date(2026, 7, 3, 10).toISOString() }),
      artifact({ id: "today", updatedAt: at(30, NOW) }),
      artifact({ id: "sep2", updatedAt: new Date(2026, 8, 2, 10).toISOString() }),
      artifact({ id: "week", updatedAt: new Date(2026, 9, 14, 10).toISOString() }),
      artifact({ id: "sep1", updatedAt: new Date(2026, 8, 20, 10).toISOString() }),
    ];
    const s = driveSections(list, NOW);
    expect(s.map((x) => [x.key, x.items.map((a) => a.id)])).toEqual([
      ["today", ["today"]],
      ["week", ["week"]],
      ["2026-09", ["sep1", "sep2"]],
      ["2026-08", ["old"]],
    ]);
    expect(s[2]?.label).toEqual({ kind: "month", year: 2026, month: 8 });
    expect(gridRows([1, 2, 3])).toEqual([[1, 2], [3]]);
  });

  test("a larger file name gets the whole row on a phone but the same order in a wide pane", () => {
    expect(driveColumns(328, 1)).toBe(2);
    expect(driveColumns(328, 1.3)).toBe(2);
    expect(driveColumns(328, 2)).toBe(1);
    expect(driveColumns(370, 3)).toBe(1);
    expect(driveColumns(640, 2)).toBe(2);
    expect(gridRows([1, 2, 3], driveColumns(328, 2))).toEqual([[1], [2], [3]]);
  });

  test("previews: a video is its still over its type's tile; a video the phone doesn't play, a file", () => {
    const file = { kind: "file" as const, size: 1, sha256: "" };
    expect(cardPreview("x", { ...file, name: "demo.mp4", contentType: "video/mp4" })).toEqual({
      kind: "video",
      ext: "MP4",
    });
    expect(cardPreview("x", { ...file, name: "tela.mov", contentType: "video/quicktime" })).toEqual({
      kind: "video",
      ext: "MOV",
    });
    // Its name says nothing: the title's does.
    expect(cardPreview("Gravação.webm", { ...file, name: "gravacao", contentType: "video/webm" })).toEqual({
      kind: "video",
      ext: "WEBM",
    });
    expect(cardPreview("x", { ...file, name: "antigo.avi", contentType: "video/x-msvideo" })).toEqual({
      kind: "file",
      ext: "AVI",
    });
  });

  test("previews: document, table, diff, file", () => {
    expect(
      cardPreview("T", { kind: "document", markdown: "# Resultado\n\nVendas *subiram*.\n- 12%\n```\ncode\n```\nFim" }),
    ).toEqual({
      kind: "document",
      head: "Resultado",
      lines: ["Vendas subiram.", "12%", "Fim"],
    });
    expect(cardPreview("T", { kind: "document", markdown: "" })).toEqual({ kind: "document", head: "T", lines: [] });
    expect(
      cardPreview("T", {
        kind: "table",
        columns: ["Mês", "Meta", "Real", "Obs"],
        rows: [
          ["Set", "120k", "134k", "x"],
          ["Ago", "110k"],
          ["Jul", "1", "2"],
          ["Jun", "1", "2"],
          ["Mai", "1", "2"],
        ],
      }),
    ).toEqual({
      kind: "table",
      columns: ["Mês", "Meta", "Real"],
      rows: [
        ["Set", "120k", "134k"],
        ["Ago", "110k", ""],
        ["Jul", "1", "2"],
        ["Jun", "1", "2"],
      ],
    });
    const patch =
      "--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@\n ctx\n-if (token) redirect()\n+if (token && !expired)\n+  redirect(next)\n same\n";
    expect(cardPreview("T", { kind: "diff", files: [{ path: "x", patch }] })).toEqual({
      kind: "diff",
      lines: [
        { kind: "del", text: "if (token) redirect()" },
        { kind: "add", text: "if (token && !expired)" },
        { kind: "add", text: "  redirect(next)" },
        { kind: "same", text: "same" },
      ],
    });
    const file = { kind: "file" as const, size: 1, sha256: "" };
    expect(cardPreview("x", { ...file, name: "a.png", contentType: "image/png" })).toEqual({ kind: "image" });
    expect(cardPreview("x", { ...file, name: "contrato.pdf", contentType: "application/pdf" })).toEqual({
      kind: "file",
      ext: "PDF",
    });
    expect(cardPreview("x", { kind: "html", html: "" })).toEqual({ kind: "file", ext: "HTML" });
  });
});

const read = (file: string) => Bun.file(new URL(`../../src/features/${file}`, import.meta.url).pathname).text();

describe("a task's GitHub link", () => {
  test("its chip says the repository and the number; only an issue or a PR is a link", () => {
    expect(githubLinkLabel("https://github.com/acme/app/pull/40/files")).toBe("app#40");
    expect(githubLinkLabel("https://github.com/acme/app/issues/12")).toBe("app#12");
    expect(isGithubLink("https://github.com/acme/app/issues/12")).toBe(true);
    expect(isGithubLink("https://github.com/acme/app")).toBe(false);
    expect(isGithubLink("https://evil.example/acme/app/issues/1")).toBe(false);
  });
});

describe("Tarefas as one list", () => {
  test("for you first, then each open stage without what is above, then what was finished today", () => {
    const agent = { type: "agent" as const, id: "a1" };
    const me = { type: "person" as const, id: "me" };
    const list = [
      issue({ number: 1, status: "in_progress", assignees: [agent], work: work("running") }),
      issue({ number: 2, status: "in_progress", assignees: [agent], work: work("waiting_input") }),
      issue({ number: 3, status: "todo", assignees: [me] }),
      issue({ number: 4, status: "in_review", assignees: [agent] }),
      issue({ number: 5, status: "todo" }),
      issue({ number: 6, status: "done", updatedAt: at(30, NOW) }),
      issue({ number: 7, status: "done", updatedAt: new Date(2026, 9, 15, 10, 0).toISOString() }),
      issue({ number: 8, status: "canceled" }),
    ];
    const shape = taskListSections(list, "me", NOW).map((s) => [s.key, s.items.map((i) => i.number)]);
    expect(shape).toEqual([
      // What waits on you comes before what is simply yours.
      ["mine", [2, 3]],
      ["in_progress", [1]],
      ["in_review", [4]],
      ["todo", [5]],
      ["doneToday", [6]],
    ]);
    // Each task once, and nothing left as an empty section.
    const doneOnly = [issue({ number: 9, status: "done", updatedAt: at(30, NOW) })];
    expect(taskListSections(doneOnly, null, NOW).map((s) => s.key)).toEqual(["doneToday"]);
    expect(taskListSections([], "me", NOW)).toEqual([]);
  });
});
