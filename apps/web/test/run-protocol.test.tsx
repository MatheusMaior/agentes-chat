import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message, RunStep } from "@agenteschat/client";
import { applyChannelEvent, emptyStreams, reconcileRuns, type StreamsState } from "@agenteschat/client";
import { splitCanceled, stopsMovedOn, workFromSteps } from "@agenteschat/client/lib/work";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { stoppedReplies } from "../stories/chat/stopped";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState, withRightHand } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const base = { channelId: "c", threadId: "t", agentId: "ada", runId: "r" };
type Ev = Parameters<typeof applyChannelEvent>[1];
const run = (events: Ev[], s: StreamsState = emptyStreams) => events.reduce((acc, e) => applyChannelEvent(acc, e), s);
/** An older server's piece of a reply (it still sent which model call it came from). */
const delta = (seq: number, turn: number, text: string) => ({ type: "agent.delta", ...base, seq, turn, text }) as Ev;

describe("server truth for live rows", () => {
  test("active-runs fills the trigger, the server start and the heartbeat of a known run", () => {
    let s = run([delta(0, 0, "oi")]);
    s = { ...s, runs: { r: { ...(s.runs.r as NonNullable<typeof s.runs.r>), lastEventAt: 1_000 } } };
    s = reconcileRuns(
      s,
      "c",
      [
        {
          runId: "r",
          agentId: "ada",
          channelId: "c",
          threadId: "t",
          status: "running",
          triggerMessageId: "m-7",
          startedAt: new Date(500).toISOString(),
          heartbeatAt: new Date(9_000).toISOString(),
        },
      ],
      10_000,
      10_000,
    );
    expect(s.runs.r?.triggerMessageId).toBe("m-7");
    expect(s.runs.r?.startedAt).toBe(500);
    expect(s.runs.r?.lastEventAt).toBe(9_000);
  });

  test("agent.run carries the trigger; a 'pensando…' row passes its message on", () => {
    const s = run([{ type: "agent.run", ...base, status: "running", triggerMessageId: "m-3" } as Ev]);
    expect(s.runs.r?.triggerMessageId).toBe("m-3");
    const p = run([
      { type: "agent.thinking", channelId: "c", threadId: "m-5", agentId: "ada", runId: null } as Ev,
      { type: "agent.run", channelId: "c", threadId: "m-5", agentId: "ada", runId: "r2", status: "running" } as Ev,
    ]);
    expect(p.runs.r2?.triggerMessageId).toBe("m-5");
  });
});

describe("work summary and stopped messages", () => {
  test("model_call narration sits before the tool calls of its turn", () => {
    const at = (s: number) => new Date(s * 1000).toISOString();
    const steps: RunStep[] = [
      { seq: 1, kind: "model_call", data: { turn: 0, narration: "Vou checar o ambiente." }, createdAt: at(0) },
      { seq: 2, kind: "tool_call", data: { name: "run_code", toolUseId: "a", input: {} }, createdAt: at(1) },
      { seq: 3, kind: "tool_result", data: { toolUseId: "a", content: "" }, createdAt: at(2) },
      { seq: 4, kind: "model_call", data: { turn: 1, narration: "" }, createdAt: at(3) },
    ];
    const w = workFromSteps(steps);
    expect(w.narration).toEqual([{ key: "say-1", turn: 0, text: "Vou checar o ambiente.", at: 0 }]);
    expect(w.steps).toHaveLength(1);
  });

  test("splitCanceled keeps the text and takes out the server's last line; the person comes from the meta", () => {
    expect(
      splitCanceled("Comecei a análise.\n\n_Interrompido por Walter._", { canceled: { byUserId: "u-walter" } }),
    ).toEqual({ body: "Comecei a análise.", canceled: true, byUserId: "u-walter", byAgentId: null, code: null });
    expect(splitCanceled("_ênfase_", {})).toEqual({
      body: "_ênfase_",
      canceled: false,
      byUserId: null,
      byAgentId: null,
      code: null,
    });
  });
});

describe("stops that are over", () => {
  const at = (minutes: number) => new Date(Date.UTC(2026, 0, 1, 12, minutes)).toISOString();
  const row = (runId: string, minutes: number, over: Partial<Message> = {}) =>
    ({
      author: { type: "agent", id: "ada" },
      agentRunId: runId,
      threadId: null,
      createdAt: at(minutes),
      ...over,
    }) as Message;
  const stop = row("r1", 1, { meta: { canceled: { byUserId: "u" } } });

  test("the agent wrote again after it in the same thread, or works here now", () => {
    expect([...stopsMovedOn([stop])]).toEqual([]);
    expect([...stopsMovedOn([row("r2", 2), stop])]).toEqual(["r1"]);
    expect([...stopsMovedOn([stop], ["ada"])]).toEqual(["r1"]);
  });

  test("another active or finished job cannot dismiss Continue on a stopped background job", () => {
    const work = { ...stop, meta: { ...stop.meta, workEnd: { id: "job", status: "canceled" } } };
    expect([...stopsMovedOn([work, row("other", 2)], ["ada"])]).toEqual([]);
  });

  test("not what it wrote before, in another thread, in the same run, as a notice, nor another agent", () => {
    const others = [
      row("r0", 0),
      row("r2", 2, { threadId: "t1" }),
      row("r1", 2),
      row("r3", 2, { meta: { notice: { kind: "run_stopped" } } }),
      row("r4", 2, { author: { type: "agent", id: "atlas" } }),
    ];
    expect([...stopsMovedOn([stop, ...others], ["atlas"])]).toEqual([]);
  });
});

describe("in the channel", () => {
  const failedJob = (askedBy: string, code = "run.provider_down"): Message => ({
    id: "failed-job",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "Não terminei.",
    mentionedAgentIds: [],
    agentRunId: "failed-run",
    meta: {
      workEnd: { id: "w1", status: "failed", errorCode: code, errorParams: { provider: "Exemplo" } },
      bodyCode: "work_end_failed",
      bodyParams: { minutes: "1" },
      replyTo: { messageId: "request", author: { type: "person", id: askedBy }, authorName: "Sam", excerpt: "Revisão" },
    },
    createdAt: new Date().toISOString(),
  });
  for (const mine of [true, false]) {
    test(`a member ${mine ? "can" : "cannot"} resume a top-level job ${mine ? "they" : "a colleague"} requested`, async () => {
      const state = seedState();
      if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
      state.messages.push(failedJob(mine ? "u-walter" : "u-joao"));
      await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
      await settle(5);
      const report = document.querySelector('[data-message-id="failed-job"]') as HTMLElement;
      expect(report.textContent).toContain("a IA de Exemplo está fora do ar");
      expect(Boolean(within(report).queryByRole("button", { name: "Continuar" }))).toBe(mine);
    });
  }

  test("a failed job keeps the model fix by Continue and drops both on success", async () => {
    const state = seedState();
    state.messages.push(failedJob("u-walter", "run.provider_model_unavailable"));
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(5);
    const report = document.querySelector('[data-message-id="failed-job"]') as HTMLElement;
    expect(within(report).getByRole("button", { name: "Trocar modelo" })).toBeTruthy();
    await act(async () => fireEvent.click(within(report).getByRole("button", { name: "Continuar" })));
    await settle(5);
    expect(report.textContent).toContain("O trabalho foi retomado.");
    expect(report.textContent).not.toContain("Continuar");
    expect(report.textContent).not.toContain("Trocar modelo");
  });

  test("a stopped message shows its text, its pill 'You stopped Ada' and Continue", async () => {
    const state = seedState();
    state.messages.push({
      id: "m-stopped",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body: "Comecei a revisar o PR.\n\n_Interrompido por Walter._",
      mentionedAgentIds: [],
      agentRunId: "r-stopped",
      meta: { canceled: { byUserId: "u-walter" } },
      createdAt: new Date().toISOString(),
    } as Message);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(5);
    const msg = screen().getByText("Comecei a revisar o PR.").closest(".ac-msg") as HTMLElement;
    const line = msg.querySelector(".run-canceled") as HTMLElement;
    expect(line.textContent).toContain("Você parou a Ada");
    expect(msg.querySelector(".ac-msg__text")?.textContent).not.toContain("Interrompido");
    // Continuar picks it up from where it stopped; the button goes away.
    await act(async () => fireEvent.click(within(line).getByRole("button", { name: "Continuar" })));
    await settle(3);
    expect(state.calls.find((c) => c.method === "agents.continueRun")?.args).toEqual([ORG_ID, "r-stopped"]);
    expect(within(msg).queryByRole("button", { name: "Continuar" })).toBeNull();
  });

  test("an answer cut off midway: what it wrote, why it stopped, and Continue for who asked", async () => {
    const state = seedState();
    const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const common = { channelId: ENG_ID, threadId: null, mentionedAgentIds: [], agentRunId: null };
    const cut = (id: string, min: number, continuable: boolean) =>
      ({
        ...common,
        id,
        author: { type: "agent", id: ADA_ID },
        body: "Half.",
        agentRunId: `r-${id}`,
        meta: {
          brainInterrupted: { brain: "claude_code", code: "canceled", text: "Half.", tools: ["Bash"], continuable },
        },
        createdAt: at(min),
      }) as Message;
    state.messages.push(
      { ...common, id: "m-ask", author: { type: "person", id: "u-walter" }, body: "Go", createdAt: at(9) } as Message,
      cut("m-old", 8, false),
      cut("m-cut", 7, true),
    );
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(5);
    const row = (id: string) => document.querySelector(`[data-message-id="${id}"]`) as HTMLElement;
    expect(row("m-cut").textContent).toContain("O computador parou o Claude Code antes de terminar.");
    expect(row("m-cut").textContent).not.toContain("Peça de novo");
    // One the server never said can go on offers nothing to press.
    expect(within(row("m-old")).queryByRole("button", { name: "Continuar" })).toBeNull();
    await act(async () => fireEvent.click(within(row("m-cut")).getByRole("button", { name: "Continuar" })));
    await settle(3);
    expect(state.calls.find((c) => c.method === "agents.continueRun")?.args).toEqual([ORG_ID, "r-m-cut"]);
    expect(within(row("m-cut")).queryByRole("button", { name: "Continuar" })).toBeNull();
  });

  test("a stopped reply with no words: its line is the first part under the name, as the kit's rule places it", async () => {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(stoppedReplies(seedState())) });
    await settle(5);
    const lines = [...document.querySelectorAll<HTMLElement>(".ac-msg__body > .run-canceled")];
    const [atlas, ada, again, alone] = lines;
    expect(lines.length).toBe(4);
    // components.css lifts a non-button event line that follows the name (or a grouped row's hidden name).
    for (const line of [ada, again, alone]) {
      expect(line?.classList.contains("ac-eventpill")).toBe(true);
      expect(line?.querySelector(".ac-btn")).toBeNull();
    }
    // Continue is the pill's own action, not a kit button: the line with it is lifted too.
    expect(again?.querySelector(".ac-eventpill__action")?.textContent).toBe("Continuar");
    // Past the work that says itself on the name's line while it is closed, as the words are.
    const above = ada?.previousElementSibling;
    expect(above?.matches(".ac-tools--away:not([data-open])")).toBe(true);
    expect(above?.previousElementSibling?.matches(".ac-msg__head")).toBe(true);
    expect(again?.previousElementSibling?.matches(".ac-visually-hidden:first-child")).toBe(true);
    // It starts where the name does: in the face's lane, the rows the kit's rule reads as such, alone in its turn too,
    // its face beside it as every row's, never on the name's line.
    for (const line of [ada, again, alone])
      expect(line?.closest(".ac-msg")?.hasAttribute("data-bubble-face")).toBe(true);
    // Past its closed work too, as Ada's.
    const work = alone?.previousElementSibling;
    expect(work?.matches(".ac-tools--away:not([data-open])")).toBe(true);
    const head = work?.previousElementSibling;
    expect(head?.matches(".ac-msg__bubble-head")).toBe(true);
    expect(head?.querySelector(".ac-msg__avatar")).toBeNull();
    expect(alone?.closest(".ac-msg")?.querySelectorAll(".ac-msg__bubble-face")).toHaveLength(1);
    // After words, the line keeps the gap between parts.
    expect(atlas?.previousElementSibling?.matches(".ac-msg__text")).toBe(true);
  });

  /** Ada's message in the channel, `minutes` ago. */
  const fromAda = (id: string, body: string, runId: string, minutes: number, meta?: Message["meta"]) =>
    ({
      id,
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body,
      mentionedAgentIds: [],
      agentRunId: runId,
      ...(meta ? { meta } : {}),
      createdAt: new Date(Date.now() - minutes * 60_000).toISOString(),
    }) as Message;

  test("a message sent with 'Parar e mandar' that stopped the task: no 'You stopped Ada', no Continuar", async () => {
    const state = seedState();
    // As the server leaves it: what Ada wrote before the send is a plain message, the sent one names the run.
    state.messages.push(fromAda("m-before", "Comecei a revisar o PR.", "r-stopped", 3), {
      id: "m-sent",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "person", id: "u-walter" },
      body: "Na verdade, só o login.",
      mentionedAgentIds: [],
      agentRunId: null,
      meta: { steerNow: true, stoppedRunIds: ["r-stopped"] },
      createdAt: new Date(Date.now() - 2 * 60_000).toISOString(),
    } as Message);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(5);
    expect(screen().getByText("Comecei a revisar o PR.")).toBeTruthy();
    expect(document.querySelector(".run-canceled")).toBeNull();
    expect(document.body.textContent).not.toContain("Você parou");
    expect(screen().queryByRole("button", { name: "Continuar" })).toBeNull();
  });

  test("who stopped it, as the pill says it: the right hand at my word, someone else, or the system's cause", async () => {
    const state = withRightHand(seedState());
    state.messages.push(
      // The right hand stopped it at my word: its name, never "Você parou", and Continuar still mine (the latest, so
      // the agent has not gone on after it).
      fromAda("m-lodi", "Comecei o relatório.\n\n_Stopped by Lodi for Walter._", "r-lodi", 1, {
        canceled: {
          byUserId: "u-walter",
          byAgentId: "00000000-0000-4000-8000-0000000000a9",
          text: "Comecei o relatório.",
        },
      }),
      // João pressed Stop.
      fromAda("m-joao", "Comecei os testes.\n\n_Stopped by João._", "r-joao", 5, {
        canceled: { byUserId: "u-joao", text: "Comecei os testes." },
      }),
      // Archived: its cause in my language, never the server's English, and nothing to continue.
      fromAda("m-archived", "Comecei o deploy.\n\n_Stopped._", "r-archived", 4, {
        canceled: { byUserId: null, code: "run.agent_archived", text: "Comecei o deploy." },
      }),
      // A cause with no words of its own: the plain stop line.
      fromAda("m-mission", "Comecei o plano.\n\n_Stopped._", "r-mission", 3, {
        canceled: { byUserId: null, code: "run.failed", text: "Comecei o plano." },
      }),
    );
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(5);
    const lineOf = (text: string) =>
      (screen().getByText(text).closest(".ac-msg") as HTMLElement).querySelector(".run-canceled") as HTMLElement;
    const lodi = lineOf("Comecei o relatório.");
    expect(lodi.textContent).toContain("Lodi parou a Ada");
    expect(lodi.textContent).not.toContain("Você");
    expect(within(lodi).getByRole("button", { name: "Continuar" })).toBeTruthy();
    expect(lineOf("Comecei os testes.").textContent).toContain("João parou a Ada");
    const archived = lineOf("Comecei o deploy.");
    expect(archived.textContent).toContain("O agente foi arquivado.");
    expect(within(archived).queryByRole("button", { name: "Continuar" })).toBeNull();
    const mission = lineOf("Comecei o plano.");
    expect(mission.textContent).toContain("Parou aqui");
    expect(within(mission).queryByRole("button", { name: "Continuar" })).toBeNull();
    expect(document.body.textContent).not.toContain("Stopped");
  });

  test("a stopped reply the agent wrote after keeps its pill and loses Continuar", async () => {
    const state = seedState();
    state.messages.push(
      fromAda("m-stopped", "Comecei a revisar o PR.\n\n_Stopped by Walter._", "r-stopped", 3, {
        canceled: { byUserId: "u-walter", text: "Comecei a revisar o PR." },
      }),
      fromAda("m-after", "Pronto, revisei o login.", "r-next", 1),
    );
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(5);
    const line = document.querySelector(".run-canceled") as HTMLElement;
    expect(line.textContent).toContain("Você parou a Ada");
    expect(within(line).queryByRole("button", { name: "Continuar" })).toBeNull();
  });

  test("a stopped reply never offers Continuar while its agent works in the conversation", async () => {
    const state = seedState();
    state.messages.push(
      fromAda("m-stopped", "Comecei a revisar o PR.\n\n_Stopped by Walter._", "r-stopped", 3, {
        canceled: { byUserId: "u-walter", text: "Comecei a revisar o PR." },
      }),
    );
    const { sockets } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(5);
    const line = () => document.querySelector(".run-canceled") as HTMLElement;
    expect(within(line()).getByRole("button", { name: "Continuar" })).toBeTruthy();
    const socket = sockets.last();
    await act(async () => socket.open());
    await act(async () =>
      socket.push({
        type: "event",
        channelId: ENG_ID,
        event: {
          channelId: ENG_ID,
          type: "agent.run",
          threadId: null,
          runId: "r-live",
          agentId: ADA_ID,
          status: "running",
        },
      }),
    );
    await settle(3);
    expect(document.querySelector('.ac-typing[data-active="true"] .ac-typing__text')?.textContent).toBe(
      "Ada pensando…",
    );
    expect(line().textContent).toContain("Você parou a Ada");
    expect(within(line()).queryByRole("button", { name: "Continuar" })).toBeNull();
  });

  test("an older reply at the step limit, or a run that stopped stuck: a plain past line, no Continuar", async () => {
    const state = seedState();
    const reply = (id: string, body: string, meta: Record<string, unknown>, minute: number) =>
      ({
        id,
        channelId: ENG_ID,
        threadId: null,
        author: { type: "agent", id: ADA_ID },
        body,
        mentionedAgentIds: [],
        agentRunId: `r-${id}`,
        meta,
        createdAt: new Date(Date.now() - (10 - minute) * 60_000).toISOString(),
      }) as Message;
    state.messages.push(
      reply("m-limit", "I ran out of steps before finishing.", { bodyCode: "step_limit", stepLimit: {} }, 0),
      reply("m-stuck", "I got stuck and stopped before finishing.", { bodyCode: "stuck" }, 1),
    );
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(5);
    for (const words of ["Meus passos acabaram antes de eu terminar.", "Travei e parei antes de terminar."]) {
      const msg = screen().getByText(words).closest(".ac-msg") as HTMLElement;
      expect(msg.querySelector(".run-canceled")).toBeNull();
      expect(within(msg).queryByRole("button", { name: "Continuar" })).toBeNull();
    }
  });

  test("Parar on a run that already finished (409 run_finished): the row just goes away", async () => {
    const state = seedState();
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(5);
    const socket = r.sockets.last();
    await act(async () => socket.open());
    await settle(2);
    // run-1 is "done" on the server (seed).
    const ids = { threadId: null, runId: "run-1", agentId: ADA_ID, channelId: ENG_ID };
    await act(async () =>
      socket.push({ type: "event", channelId: ENG_ID, event: { type: "agent.run", ...ids, status: "running" } }),
    );
    await act(async () => socket.push({ type: "event", channelId: ENG_ID, event: { type: "agent.typing", ...ids } }));
    await settle(2);
    // The composer's send button is the stop while the box is empty: one click, nothing asked.
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Parar a Ada" })));
    await settle(4);
    expect(state.calls.some((c) => c.method === "agents.cancelRun")).toBe(true);
    expect(document.querySelector('[data-run-id="run-1"]')).toBeNull();
  });
});
