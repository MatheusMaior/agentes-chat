import { describe, expect, test } from "bun:test";
import type { EndedTask, ManagedTask } from "@agenteschat/client";
import {
  computerRoomText,
  returnCanceledText,
  returnPlace,
  taskWaitGroups,
  taskWaitGroupText,
  waitLeadOf,
} from "@agenteschat/client/lib/task-manager";
import {
  agentTasksHref,
  agentTasksOf,
  busyComputers,
  doneTodayOf,
  groupLine,
  heldRow,
  isHere,
  requestWords,
  rowState,
  taskHref,
  taskLine,
  taskSection,
  taskStateWords,
  taskStepLines,
  tasksBadge,
  tasksByState,
} from "../../src/features/task-manager/logic";
import { translator } from "./fixtures";

const task = (over: Partial<ManagedTask> & { runId: string }): ManagedTask => ({
  agentId: "dev",
  channelId: "dm1",
  channelKind: "dm",
  channelName: null,
  threadId: null,
  status: "running",
  startedAt: null,
  createdAt: "2026-11-02T14:00:00.000Z",
  label: null,
  background: false,
  routine: null,
  plan: null,
  requester: null,
  brain: "model",
  machine: null,
  now: null,
  steps: 0,
  pendingMessageIds: [],
  canStop: true,
  ...over,
});

const ended = (over: Partial<EndedTask> & { runId: string }): EndedTask => ({
  agentId: "dev",
  channelId: "c1",
  channelKind: "channel",
  channelName: "produto",
  threadId: null,
  status: "done",
  label: "Revisar o PR #231",
  background: false,
  routine: null,
  startedAt: "2026-11-02T13:00:00.000Z",
  finishedAt: "2026-11-02T13:20:00.000Z",
  stoppedBy: null,
  ...over,
});

const NONE: ReadonlySet<string> = new Set();

describe("a task's row (ADR 0128)", () => {
  test("its state: working, waiting on an ok or an answer, queued, and stopping once asked here", async () => {
    const t = await translator("pt-BR");
    const said = (over: Partial<ManagedTask>, stopping = NONE) =>
      taskStateWords(t, "pt-BR", task({ runId: "r1", ...over }), rowState(task({ runId: "r1", ...over }), stopping), 0)
        .state;
    expect(said({ status: "running" })).toBe("Trabalhando");
    expect(said({ status: "waiting_approval" })).toBe("Esperando você");
    expect(said({ status: "waiting_input" })).toBe("Espera resposta");
    expect(said({ status: "queued" })).toBe("Na fila");
    expect(said({ status: "waiting_approval" }, new Set(["r1"]))).toBe("Parando…");
  });

  test("an agent's row: how its tasks stand, or queued when they only wait their turn", async () => {
    const t = await translator("pt-BR");
    expect(groupLine(t, { working: 1, waiting: 1 })).toEqual({
      mark: "working",
      text: "1 trabalhando · 1 espera você",
    });
    expect(groupLine(t, { working: 0, waiting: 2 })).toEqual({ mark: "waiting", text: "2 esperam você" });
    expect(groupLine(t, { working: 0, waiting: 0 })).toEqual({ mark: "queued", text: "Na fila" });
    expect(groupLine(t, { working: 0, waiting: 0 }, "Pausada: plano a 95% da semana").text).toBe(
      "Pausada: plano a 95% da semana",
    );
  });
});

describe("by how each stands (direction A)", () => {
  const work = (state: NonNullable<ManagedTask["work"]>["state"], since = "2026-11-02T14:00:00.000Z") => ({
    state,
    since,
    card: null,
  });

  test("sections: waiting on you, at work, later; the server's word first, an older server's by status", () => {
    const by = tasksByState([
      task({ runId: "ok", status: "waiting_approval", work: work("you", "2026-11-02T13:42:00.000Z") }),
      task({ runId: "ask", status: "waiting_input", work: work("you", "2026-11-02T13:57:00.000Z") }),
      task({ runId: "run", work: work("working", "2026-11-02T13:50:00.000Z") }),
      task({ runId: "routine", background: true, work: work("working", "2026-11-02T13:58:00.000Z") }),
      task({ runId: "line", status: "queued", work: work("queued") }),
      // Someone else's ok: later, never "Esperando você".
      task({ runId: "theirs", status: "waiting_approval", work: work("approval") }),
      // Held by its plan: the server sends no work.
      task({ runId: "plan", status: "waiting_input", held: "plan", work: null }),
      // An older server: by its status.
      task({ runId: "old", status: "waiting_approval" }),
    ]);
    // Each section's longest standing first.
    expect(by.you.map((x) => x.runId)).toEqual(["ok", "ask", "old"]);
    expect(by.working.map((x) => x.runId)).toEqual(["run", "routine"]);
    expect(by.later.map((x) => x.runId).sort()).toEqual(["line", "plan", "theirs"]);
    expect(taskSection(task({ runId: "o2", status: "running" }))).toBe("working");
    expect(taskSection(task({ runId: "o3", status: "queued" }))).toBe("later");
  });

  test("the second line: what it asks of you, who asked and what it does, or what holds it", async () => {
    const t = await translator("pt-BR");
    const line = (x: ManagedTask, okWhat: string | null = null, stopping = NONE) =>
      taskLine(t, "pt-BR", x, rowState(x, stopping), {
        meId: "me",
        agentName: (id) => (id === "a1" ? "Theo" : undefined),
        now: Date.parse("2026-11-02T14:10:00.000Z"),
        okWhat,
      });
    const ok = task({ runId: "ok", status: "waiting_approval", work: work("you") });
    expect(line(ok)).toEqual({ text: "Quer seu ok", tone: "you" });
    expect(line(ok, "Enviar um e-mail").text).toBe("Quer seu ok · Enviar um e-mail");
    expect(line(task({ runId: "q", status: "waiting_input", work: work("you") }))).toEqual({
      text: "Fez uma pergunta para você",
      tone: "you",
    });
    // At work: the reader's own says only what it does; anyone else's says who asked first.
    expect(line(task({ runId: "w1", requester: { userId: "me", name: "Bia" } }))).toEqual({
      text: "Trabalhando",
      tone: "working",
    });
    expect(line(task({ runId: "w2", requester: { userId: "u2", name: "Bruno Lima" } })).text).toBe(
      "Bruno Lima pediu · trabalhando",
    );
    const handed = task({ runId: "w3", delegation: { agentId: "a1", origin: { kind: "agent" } } });
    expect(line(handed).text).toBe("Theo pediu · trabalhando");
    expect(line(task({ runId: "w4", background: true })).text).toBe("Rotina · trabalhando");
    // Later: faint, in its wait's words; someone else's ok in neutral words.
    expect(line(task({ runId: "l1", status: "queued", work: work("queued") }))).toEqual({
      text: "Na fila",
      tone: "later",
    });
    // The work line's own sentence-start words, never a translation with its first letter changed (ADR 0122).
    expect(line(task({ runId: "l2", status: "waiting_approval", work: work("approval") })).text).toBe(
      "Aguardando aprovação",
    );
    expect(line(ok, null, new Set(["ok"]))).toEqual({ text: "Parando…", tone: "stopping" });
  });

  test("a busy computer is said once over what it holds; the request row says who asked and where", async () => {
    const t = await translator("pt-BR");
    const line = { machineId: "m1", position: 1, of: 2, people: false, estimatedStartAt: null };
    const held = task({ runId: "h", status: "waiting_input", held: "computer_busy", line });
    const computers = [
      { id: "m1", name: "Computador da equipe", working: 1, inLine: 1 },
      { id: "m2", name: "Servidor", working: 0, inLine: 3 },
    ];
    expect(busyComputers([held, task({ runId: "x", status: "queued" })], computers).map((m) => m.id)).toEqual(["m1"]);
    expect(busyComputers([], computers)).toEqual([]);
    const names = (id: string) => (id === "a1" ? "Theo" : undefined);
    const asked = task({ runId: "r", channelKind: "channel", channelName: "vendas" });
    expect(requestWords(t, { ...asked, requester: { userId: "me", name: "Bia" } }, "me", names)).toEqual({
      who: "Você pediu",
      where: "#vendas",
    });
    expect(requestWords(t, { ...asked, requester: { userId: "u2", name: "Bruno Lima" } }, "me", names).who).toBe(
      "Bruno Lima pediu",
    );
    expect(
      requestWords(t, { ...asked, delegation: { agentId: "a1", origin: { kind: "agent" } } }, "me", names).who,
    ).toBe("Theo pediu");
    // Nobody asked by name: its place alone.
    const routine = task({ runId: "rt", background: true, routine: { id: "rt1", name: "Resumo do dia" } });
    expect(requestWords(t, routine, "me", names)).toEqual({ who: "Rotina «Resumo do dia»", where: null });
  });

  test("its steps: each call when it was made, the last one running while it works", () => {
    const at = (s: number) => new Date(Date.UTC(2026, 10, 2, 14, 20, s)).toISOString();
    const data = {
      run: { createdAt: at(0), finishedAt: null },
      steps: [
        { seq: 1, kind: "tool_call", data: { toolUseId: "t1", name: "create_issue", input: {} }, createdAt: at(1) },
        { seq: 2, kind: "tool_result", data: { toolUseId: "t1", content: "ok" }, createdAt: at(2) },
        { seq: 3, kind: "tool_call", data: { toolUseId: "t2", name: "list_issues", input: {} }, createdAt: at(3) },
      ],
    };
    expect(taskStepLines(data, true).map((s) => [s.line.key, s.line.state, s.at])).toEqual([
      ["t1", "done", at(1)],
      ["t2", "run", at(3)],
    ]);
    // Not working (it waits on you, or it ended): the held call stays held.
    expect(taskStepLines(data, false).map((s) => s.line.state)).toEqual(["done", "stop"]);
  });
});

describe("an agent's tasks, from its DM's header", () => {
  const here = task({ runId: "here", createdAt: "2026-11-02T14:00:00.000Z" });
  const review = task({
    runId: "review",
    channelId: "c1",
    channelKind: "channel",
    channelName: "produto",
    status: "waiting_approval",
    createdAt: "2026-11-02T13:50:00.000Z",
  });
  const routine = task({
    runId: "routine",
    channelId: "room",
    background: true,
    routine: { id: "rt1", name: "Atualizar as dependências" },
    createdAt: "2026-11-02T13:00:00.000Z",
  });
  const other = task({ runId: "other", agentId: "infra", channelId: "c2" });
  const place = { channelId: "dm1", threadId: null };

  test("people's tasks first, then the routines', the ones asked here tagged; how many work, wait, can stop", () => {
    const view = agentTasksOf([here, review, routine, other], "dev", place, NONE);
    expect(view?.rows.map((r) => [r.task.runId, r.here])).toEqual([
      ["review", false],
      ["here", true],
      ["routine", false],
    ]);
    expect(view?.working).toBe(2);
    expect(view?.you).toBe(1);
    expect(view?.stoppable).toEqual(["review", "here", "routine"]);
  });

  test("one asked to stop, or one they may not stop, isn't stopped again by 'Parar todas'", () => {
    const view = agentTasksOf([here, { ...review, canStop: false }, routine], "dev", place, new Set(["here"]));
    expect(view?.stoppable).toEqual(["routine"]);
  });

  test("nothing while the agent has no tasks; nothing tagged when opened from nowhere", () => {
    expect(agentTasksOf([other], "dev", place, NONE)).toBeNull();
    expect(agentTasksOf([here], "dev", null, NONE)?.rows.map((r) => r.here)).toEqual([false]);
  });

  test("in a thread, here is that thread; the DM's main timeline is elsewhere", () => {
    const inThread = task({ runId: "thread", threadId: "t1" });
    expect(isHere(inThread, { channelId: "dm1", threadId: "t1" })).toBe(true);
    expect(isHere(here, { channelId: "dm1", threadId: "t1" })).toBe(false);
    const view = agentTasksOf([here, inThread], "dev", { channelId: "dm1", threadId: "t1" }, NONE);
    expect(view?.rows.filter((r) => r.here).map((r) => r.task.runId)).toEqual(["thread"]);
  });

  test("the header's count: the clock in ink while some work, the waiting mark otherwise, and who waits when both", () => {
    const both = agentTasksOf([here, review], "dev", place, NONE);
    expect(both && tasksBadge(both)).toEqual({ count: 2, mark: "working", waiting: 1, room: 1.9 });
    const waits = agentTasksOf([review], "dev", place, NONE);
    expect(waits && tasksBadge(waits)).toEqual({ count: 1, mark: "ok", waiting: null, room: 1.3 });
    const queued = agentTasksOf([{ ...here, status: "queued" }], "dev", place, NONE);
    expect(queued && tasksBadge(queued).mark).toBe("queued");
    // Someone else's ok: no amber count and no waiting mark, the clock.
    const theirs = { ...review, work: { state: "approval" as const, since: "2026-11-02T13:50:00.000Z", card: null } };
    const others = agentTasksOf([theirs], "dev", place, NONE);
    expect(others?.you).toBe(0);
    expect(others && tasksBadge(others)).toEqual({ count: 1, mark: "queued", waiting: null, room: 1.3 });
    const busy = agentTasksOf([here, theirs], "dev", place, NONE);
    expect(busy && tasksBadge(busy)).toEqual({ count: 2, mark: "working", waiting: null, room: 1.3 });
  });

  test("'Feitas hoje' counts what the agent finished, not what was stopped or failed", () => {
    const list = [
      ended({ runId: "a" }),
      ended({ runId: "b", status: "canceled" }),
      ended({ runId: "c", status: "failed" }),
      ended({ runId: "d", agentId: "infra" }),
    ];
    expect(doneTodayOf(list, "dev")).toBe(1);
  });

  test("its request opens where it was asked; work another agent handed it, where that was handed off", () => {
    expect(taskHref(task({ runId: "r1", channelId: "c1", threadId: "t1" }))).toBe("/chat/c1?thread=t1");
    // Its own conversation is two agents' DM, which nobody opens; a routine's room neither.
    expect(taskHref(task({ runId: "r2", channelId: "dm-ag", betweenAgents: true }))).toBeNull();
    expect(taskHref(task({ runId: "r3", background: true }))).toBeNull();
    const from = {
      channelId: "c-vendas",
      channelKind: "channel" as const,
      channelName: "vendas",
      threadId: "t9",
      messageId: "m9",
      label: null,
    };
    expect(
      taskHref(
        task({
          runId: "r4",
          channelId: "dm-ag",
          betweenAgents: true,
          delegation: { agentId: "ada", origin: { kind: "agent" }, from },
        }),
      ),
    ).toBe("/chat/c-vendas?thread=t9&m=m9");
  });

  test("its screen knows the conversation it came from", () => {
    expect(agentTasksHref("dev", { channelId: "dm1", threadId: null })).toBe("/agent-tasks/dev?channel=dm1");
    expect(agentTasksHref("dev", { channelId: "dm1", threadId: "t1" })).toBe("/agent-tasks/dev?channel=dm1&thread=t1");
    expect(agentTasksHref("dev", null)).toBe("/agent-tasks/dev");
  });
});

describe("a computer's line (ADR 0128)", () => {
  const now = Date.parse("2026-11-02T14:00:00.000Z");
  const full = { machineId: "m1", position: 2, of: 3, people: false, estimatedStartAt: null };

  test("a task waiting its turn says its place, and the first in line that it starts soon, whatever its estimate", async () => {
    const t = await translator("pt-BR");
    const inLine = task({ runId: "r1", status: "waiting_input", held: "computer_busy", line: full });
    const words = (x: ManagedTask) => taskStateWords(t, "pt-BR", x, rowState(x, NONE), now);
    const one = { state: "Na fila · começa em seguida", next: null };
    expect(words(inLine)).toEqual({ state: "Na fila · 2º", next: null });
    expect(words({ ...inLine, line: null })).toEqual(one);
    expect(words({ ...inLine, line: { ...full, position: 1, estimatedStartAt: "2026-11-02T14:03:00.000Z" } })).toEqual(
      one,
    );
    expect(words(task({ runId: "r2" })).state).toBe("Trabalhando");
  });

  test("a task's screen has a row to what holds it with nobody to answer: its plan or budget, its computer away", async () => {
    const t = await translator("pt-BR");
    const mac = { id: "m1", name: "Mac" };
    const row = (x: ManagedTask, stopping = NONE) => heldRow(t, x, rowState(x, stopping));
    const usage = { icon: "chart", label: "Ver uso", href: "/usage" } as const;
    expect(row(task({ runId: "p", status: "waiting_input", held: "plan", machine: mac }))).toEqual(usage);
    expect(row(task({ runId: "b", status: "waiting_input", held: "budget" }))).toEqual(usage);
    expect(row(task({ runId: "o", status: "waiting_input", held: "computer_offline", machine: mac }))).toEqual({
      icon: "laptop",
      label: "Abrir o computador",
      href: "/computer/dev",
    });
    // In line: its line's own row (`QueueSheet`), as the web's wait opens it, not a second one.
    const inLine = task({ runId: "q", status: "waiting_input", held: "computer_busy", machine: mac, line: full });
    expect(waitLeadOf(inLine)).toEqual({ to: "queue", machineId: "m1" });
    expect(row(inLine)).toBeNull();
    // Waiting on a person, working, or asked to stop: nothing holds it but them.
    expect(row(task({ runId: "a", status: "waiting_input" }))).toBeNull();
    expect(row(task({ runId: "w" }))).toBeNull();
    const plan = task({ runId: "s", status: "waiting_input", held: "plan" });
    expect(row(plan, new Set(["s"]))).toBeNull();
  });

  test("a computer on the task manager: how many wait, or room, and how many run", async () => {
    const t = await translator("pt-BR");
    expect(computerRoomText(t, { working: 3, inLine: 2 })).toBe("2 na fila · 3 trabalhando");
    expect(computerRoomText(t, { working: 1, inLine: 0 })).toBe("Tem espaço · 1 trabalhando");
    expect(computerRoomText(t, { working: 0, inLine: 0 })).toBe("Tem espaço");
  });
});

describe("why a task waits", () => {
  const now = new Date(2026, 10, 5, 10, 0).getTime();
  const resetsAt = new Date(2026, 10, 7, 18, 0).toISOString();
  const wait = {
    code: "usage_pause",
    key: "plan:m1:claude_code:a1",
    plan: "Claude",
    model: null,
    scope: null,
    percent: 95,
    window: "seven_day",
    resetsAt,
    canContinue: true,
  };
  const routine = (runId: string, canContinue: boolean) =>
    task({
      runId,
      status: "waiting_input",
      held: "plan",
      background: true,
      wait: { ...wait, canContinue },
    });

  test("the row says the same as the web's: what holds it, when it's back", async () => {
    const t = await translator("pt-BR");
    const paused = routine("r1", true);
    expect(taskStateWords(t, "pt-BR", paused, rowState(paused, NONE), now)).toEqual({
      state: "Pausada: plano a 95% da semana",
      next: "Volta sáb\u00a0às\u00a018:00",
    });
  });

  test("the line over rows on the same limit, and who may continue", async () => {
    const t = await translator("pt-BR");
    const [group] = taskWaitGroups([routine("r1", true), routine("r2", false)]);
    if (!group) throw new Error("no group");
    expect(taskWaitGroupText(t, "pt-BR", group, now)).toBe(
      "2 rotinas pausadas: o plano do Claude está em 95% da semana e volta sáb\u00a0às\u00a018:00. O restante fica para as conversas.",
    );
    expect(group.continuable).toEqual(["r1"]);
  });
});

describe("returns agents set (Retornos, ADR 0037 addendum)", () => {
  test("where one lands, and how a canceled one ended: by its time, by you, by someone, by the agent", async () => {
    const t = await translator("pt-BR");
    expect(returnPlace(t, { channelKind: "channel", channelName: "vendas" })).toBe("#vendas");
    expect(returnPlace(t, { channelKind: "dm", channelName: null })).toBe("Conversa direta");
    expect(returnPlace(t, { channelKind: "task", channelName: null })).toBeNull();
    expect(returnCanceledText(t, { canceledBy: null }, "u1", "Ada")).toBe("Retorno cancelado");
    expect(returnCanceledText(t, { canceledBy: { kind: "person", userId: "u1", name: "Ana" } }, "u1", "Ada")).toBe(
      "Você cancelou o retorno",
    );
    expect(returnCanceledText(t, { canceledBy: { kind: "person", userId: "u2", name: "Ana" } }, "u1", "Ada")).toBe(
      "Retorno cancelado por Ana",
    );
    expect(returnCanceledText(t, { canceledBy: { kind: "agent", agentId: "a1" } }, "u1", "Ada")).toBe(
      "Retorno cancelado por Ada",
    );
  });
});
