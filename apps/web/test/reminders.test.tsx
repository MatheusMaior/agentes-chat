import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Routine } from "@agenteschat/client";
import { activityText, toolActivity } from "@agenteschat/client/lib/activity";
import {
  browserTimezone,
  isRoutineCall,
  onceParts,
  reminderBody,
  routineReplyOf,
} from "@agenteschat/client/lib/routines";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createI18n } from "@/i18n";
import { isDoneOnce } from "@/pages/RoutinesPage";
import { ADA_ID, createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const DM_ID = "00000000-0000-4000-8000-0000000000d1";
const base = {
  agentId: ADA_ID,
  prompt: "Ligar para o fornecedor",
  createdAt: "2026-10-15T12:00:00.000Z",
  access: "read",
  report: "when_new",
  pausedReason: null,
  failuresInRow: 0,
  state: "active",
  waitingFor: null,
  brain: { kind: "model", machineName: null },
  health: { ok: 0, silent: 0, failed: 0, skipped: 0, missed: 0, total: 0 },
  canSeeDetails: true,
  canManage: true,
  recentRuns: [],
  usage: { runs: 0, tokens: 0, costNanoUsd: 0, billedTo: "api" },
} satisfies Partial<Routine>;
const once = (at: string) => ({ type: "once" as const, at, timezone: "America/Sao_Paulo", description: "" });
const routines: Routine[] = [
  {
    ...base,
    id: "r-dm",
    name: "Lembrete: ligar para o fornecedor",
    target: { type: "conversation", channelId: DM_ID, threadId: null, reminder: true, forUserId: "u-walter" },
    trigger: once("2026-10-16T12:00:00.000Z"),
    active: true,
    nextRunAt: "2026-10-16T12:00:00.000Z",
    lastRun: null,
  },
  {
    ...base,
    id: "r-thread",
    name: "Resumo do deploy",
    target: { type: "conversation", channelId: GENERAL_ID, threadId: "m-1", reminder: false },
    trigger: once("2026-10-17T18:30:00.000Z"),
    active: true,
    nextRunAt: "2026-10-17T18:30:00.000Z",
    lastRun: null,
  },
  {
    ...base,
    id: "r-done",
    name: "Lembrete: revisar o PR",
    target: { type: "conversation", channelId: ENG_ID, threadId: null, reminder: true },
    trigger: once("2026-10-14T12:00:00.000Z"),
    active: false,
    nextRunAt: null,
    lastRun: {
      id: "x",
      at: "2026-10-14T12:00:00.000Z",
      status: "reported",
      code: null,
      summary: "Lembrete enviado",
      brain: null,
      link: null,
      finishedAt: "2026-10-14T12:00:00.000Z",
    },
  },
];

describe("Rotinas: reminders and one-offs from the chat", () => {
  const open = async () => {
    const state = seedState({
      dms: [{ channelId: DM_ID, with: { type: "person", id: "u-joao", name: "Jorge", handle: "jorge" } }],
    });
    const api = createFakeApi(state);
    api.routines.list = async () => routines;
    await renderApp(`/org/${ORG_ID}/routines`, { api });
    await settle(8);
  };

  test("a reminder's row: its bell for a trigger, 'Uma vez · sex, 16/10 às 09:00', its zone named only on a device elsewhere", async () => {
    await open();
    const dm = screen().getByRole("article", { name: "Lembrete: ligar para o fornecedor" });
    // No chip: the trigger's icon is the reminder's bell. Where it goes is in its details.
    expect(dm.querySelector(".ac-chip")).toBeNull();
    expect(dm.querySelector(".routine-row__to > svg")).not.toBeNull();
    expect(dm.textContent).toContain("Uma vez · sex, 16/10 às 09:00");
    expect(dm.textContent?.includes("(horário\u00a0de\u00a0Brasília)")).toBe(browserTimezone() !== "America/Sao_Paulo");
    expect(dm.textContent).not.toContain("na DM com o Jorge");
    // A plain reminder has nothing to run now.
    expect(within(dm).queryByRole("button", { name: "Rodar agora" })).toBeNull();
    const thread = screen().getByRole("article", { name: "Resumo do deploy" });
    expect(thread.textContent).not.toContain("Lembrete");
    // Active is a switch on the row.
    expect(within(thread).getByRole("switch", { name: "Ativa: Resumo do deploy" })).toBeTruthy();
  });

  test("fired one-offs are muted under 'Concluídos'", async () => {
    await open();
    expect(screen().queryByRole("article", { name: "Lembrete: revisar o PR" })).toBeNull();
    const toggle = screen().getByRole("button", { name: "Concluídos (1)" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await act(async () => fireEvent.click(toggle));
    const done = screen().getByRole("article", { name: "Lembrete: revisar o PR" });
    expect(done.hasAttribute("data-done")).toBe(true);
    expect(done.textContent).toContain("Rodou");
    expect(within(done).queryByRole("switch")).toBeNull();
    expect(within(done).queryByRole("checkbox")).toBeNull();
  });

  test("rules", () => {
    expect(onceParts("pt-BR", "2026-10-16T12:00:00.000Z", "America/Sao_Paulo")).toEqual({
      weekday: "sex",
      date: "16/10",
      time: "09:00",
      zone: "horário de Brasília",
    });
    expect(routines.map(isDoneOnce)).toEqual([false, false, true]);
  });
});

describe("reminder messages and activity", () => {
  test("a plain reminder says so on its name's line: 'Lembrete', whom it is for, its words without the mention", async () => {
    const state = seedState();
    state.messages.push({
      id: "m-rem",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body: "@walter Reminder: ligar para o fornecedor",
      mentionedAgentIds: [],
      agentRunId: null,
      meta: { reminder: true, routine: { id: "r-dm", name: "Lembrete: ligar", runId: "x" } },
      createdAt: new Date().toISOString(),
    });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const row = screen()
      .getAllByRole("article")
      .find((a) => a.textContent?.includes("ligar para o fornecedor")) as HTMLElement;
    expect(row.textContent).toContain("Ada");
    // On its name's line, as a routine is: "Lembrete", opening the routine behind it in place, and whom it is for.
    // Nothing of it in the words' place.
    const line = row.querySelector(".ac-msg__author") as HTMLElement;
    expect([...line.querySelectorAll(".msg-reminder")].map((el) => el.textContent)).toEqual(["Lembrete", "Para você"]);
    expect(within(line).getByRole("link", { name: "Lembrete" }).getAttribute("href")).toContain("open=r-dm");
    expect(row.querySelector(".ac-msg__text .msg-reminder")).toBeNull();
    // "For you" says it: no mention's tint behind it, though its words name the viewer.
    expect(row.classList.contains("ac-msg--mentions-me")).toBe(false);
    // Its words lose the mention they open with: its name's line says whom it is for.
    expect(row.querySelector('.ac-msg__text [class*="ac-mention"]')).toBeNull();
    expect(row.textContent).toContain("ligar para o fornecedor");
    // The server's English prefix gives way to the translated label (older messages said "Lembrete: …").
    expect(row.textContent).not.toContain("Reminder:");
    expect(reminderBody("@ana Lembrete: pagar", { reminder: true })).toBe("@ana pagar");
    expect(reminderBody("Reminder: x", {})).toBe("Reminder: x");
    expect(row.textContent).not.toContain("Rotina «");
    const agent = { type: "agent" };
    expect(routineReplyOf({ author: agent, meta: { reminder: true, routine: { id: "r", name: "x" } } })).toBeNull();
    expect(routineReplyOf({ author: agent, meta: { routine: { id: "r", name: "x" } } })).toMatchObject({ id: "r" });
  });

  test("a routine's call written as its creator is hidden: only the agent's answer shows", async () => {
    const state = seedState();
    state.messages.push({
      id: "m-routine",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "person", id: "u-walter" },
      body: "@ada Verifique os eventos novos da última hora e avise aqui.",
      mentionedAgentIds: [ADA_ID],
      agentRunId: null,
      meta: { routine: { id: "r-1", name: "Eventos", runId: "x" } },
      createdAt: new Date().toISOString(),
    });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const rows = screen().getAllByRole("article");
    expect(rows.some((a) => a.textContent?.includes("Verifique os eventos novos"))).toBe(false);
    expect(isRoutineCall({ author: { type: "person" }, meta: { routine: { id: "r", name: "x" } } })).toBe(true);
    // An agent's message with `meta.routine` is what the routine found: it shows, tagged.
    expect(isRoutineCall({ author: { type: "agent" }, meta: { routine: { id: "r", name: "x" } } })).toBe(false);
  });

  test("activity verbs for scheduling from the chat", () => {
    const i18n = createI18n("pt-BR");
    const t = i18n.t.bind(i18n);
    const say = (tool: string) =>
      activityText(t, [{ id: "a", type: "agent", name: "Theo", activity: toolActivity(tool) }]);
    expect(say("schedule_reminder")).toBe("Theo está agendando um lembrete…");
    expect(say("create_routine")).toBe("Theo está criando uma rotina…");
  });
});
