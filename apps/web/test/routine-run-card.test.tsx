import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { ApiClient, Message, Routine, RoutineRun } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { routineRun } from "./fakes/planning";
import { renderApp, settle } from "./render";

afterEach(() => cleanup());

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const ROUTINE_ID = "00000000-0000-4000-8000-0000000000f1";
const RUN_ID = "00000000-0000-4000-8000-0000000000f2";

/** A routine as the server sends it (ADR 0053 §11), with its last runs. */
const routine = (recentRuns: RoutineRun[], over: Partial<Routine> = {}): Routine => ({
  id: ROUTINE_ID,
  name: "Erros do Sentry",
  agentId: ADA_ID,
  prompt: "Olhe os erros novos do Sentry e conte o que achar.",
  target: { type: "channel", channelId: ENG_ID },
  trigger: {
    type: "schedule",
    phrase: null,
    rule: { freq: "daily", times: ["09:00"], timezone: "America/Sao_Paulo" },
    cron: "0 9 * * *",
    timezone: "America/Sao_Paulo",
    description: "Todos os dias, às 09:00",
  },
  active: true,
  nextRunAt: new Date(Date.now() + 3_600_000).toISOString(),
  createdAt: ago(60 * 24),
  access: "read",
  report: "when_new",
  pausedReason: null,
  failuresInRow: 0,
  state: "running",
  waitingFor: null,
  brain: { kind: "model", machineName: null },
  health: { ok: 0, silent: 0, failed: 0, skipped: 0, missed: 0, total: 0 },
  canSeeDetails: true,
  canManage: true,
  lastRun: null,
  recentRuns,
  usage: { runs: 0, tokens: 0, costNanoUsd: 0, billedTo: "api" },
  ...over,
});

/** The agent's reply in #eng that started the routine (`meta.routineRuns`), and the routines this person sees. */
async function open(list: Routine[]) {
  const state = seedState();
  state.messages = state.messages.filter((m) => m.channelId !== ENG_ID);
  state.messages.push({
    id: "reply",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "Rodei a rotina agora; conto aqui quando terminar.",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: ago(3),
    meta: { routineRuns: [{ routineId: ROUTINE_ID, runId: RUN_ID }] },
  } as Message);
  const base = createFakeApi(state);
  const calls: string[] = [];
  const api: ApiClient = {
    ...base,
    routines: {
      ...base.routines,
      list: async () => structuredClone(list),
      runs: async () => [],
      stop: async (_orgId, id) => {
        calls.push(`stop:${id}`);
        return structuredClone(list[0] as Routine);
      },
    },
  };
  const view = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
  return { card: document.querySelector(".task-line") as HTMLElement | null, calls, view };
}

describe("a routine the agent started from the conversation", () => {
  test("its card under the reply: the routine, working with its minutes, and Stop for who manages it", async () => {
    const running = routineRun({ id: RUN_ID, at: ago(3), finishedAt: null, status: "running" });
    const { card, calls } = await open([routine([running])]);
    if (!card) throw new Error("no card");
    expect(card.querySelector(".task-line__t")?.textContent).toBe("Rotina «Erros do Sentry»");
    expect(card.querySelector(".task-line__state")?.textContent).toBe("Trabalhando");
    expect(card.querySelector(".task-line__time")?.textContent).toBe("Começou há 3 min");
    await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Parar: Erros do Sentry" })));
    // Asked first: this run can't be continued.
    const ask = within(document.body).getByRole("dialog", { name: "Parar “Erros do Sentry”?" });
    expect(ask.textContent).toContain("A Ada para agora. Esta execução não pode ser continuada.");
    expect(calls).toEqual([]);
    await act(async () => fireEvent.click(within(ask).getByRole("button", { name: "Parar" })));
    await settle(2);
    expect(calls).toEqual([`stop:${ROUTINE_ID}`]);
  });

  test("its question leaves with the run it asked about: Stop would end the next one", async () => {
    const running = routineRun({ id: RUN_ID, at: ago(3), finishedAt: null, status: "running" });
    const list = [routine([running])];
    const { card, calls, view } = await open(list);
    if (!card) throw new Error("no card");
    await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Parar: Erros do Sentry" })));
    expect(within(document.body).getByRole("dialog", { name: "Parar “Erros do Sentry”?" })).toBeTruthy();
    const next = routineRun({ id: "next", at: ago(0), finishedAt: null, status: "running" });
    list[0] = routine([next, { ...running, status: "silent", finishedAt: ago(0) }]);
    await act(() => view.services.queryClient.invalidateQueries());
    await settle(4);
    expect(within(document.body).queryByRole("dialog")).toBeNull();
    expect(calls).toEqual([]);
  });

  test("waiting for my approval: the state with a colour, as on any task's line", async () => {
    const waiting = routineRun({ id: RUN_ID, at: ago(3), finishedAt: null, status: "waiting", approvalId: "a-1" });
    const { card } = await open([routine([waiting])]);
    expect(card?.querySelector(".ac-chip--waiting")?.textContent).toBe("Esperando sua aprovação");
  });

  test("once it reported elsewhere: done, and See the result opens it there", async () => {
    const link = { channelId: GENERAL_ID, threadId: null, messageId: "found" };
    const run = routineRun({ id: RUN_ID, at: ago(5), finishedAt: ago(1), status: "reported", link });
    const { card, view } = await open([routine([run], { state: "active" })]);
    if (!card) throw new Error("no card");
    expect(card.querySelector(".task-line__state")?.textContent).toContain("Pronto");
    expect(card.querySelector(".task-line__time")?.textContent).toBe("Terminou em 4\u00a0min");
    expect(within(card).queryByRole("button", { name: /^Parar/ })).toBeNull();
    await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Ver resultado" })));
    await settle(2);
    expect(view.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${GENERAL_ID}`);
    expect(view.router.state.location.search).toMatchObject({ m: "found" });
  });

  test("no Stop for who doesn't manage the routine, and no card for one this person doesn't see", async () => {
    const running = routineRun({ id: RUN_ID, at: ago(1), finishedAt: null, status: "running" });
    const { card } = await open([routine([running], { canManage: false })]);
    if (!card) throw new Error("no card");
    expect(within(card).queryByRole("button", { name: /^Parar/ })).toBeNull();
    cleanup();
    expect((await open([])).card).toBeNull();
  });
});
