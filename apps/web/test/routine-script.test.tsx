import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { ApiClient, Routine, RoutineRun, RoutineScript } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { scripted } from "../stories/work/routine-script";
import { ATLAS_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { FAKE_ROUTINE_SCRIPT, FAKE_ROUTINE_SCRIPT_TOOLS, routineRun } from "./fakes/planning";
import { shownText } from "./hint";
import { renderApp, screen, settle } from "./render";

/** ADR 0317: a routine's script on its page, its code, the way back to its agent, and what it did on each run. */

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const script = (over: Partial<RoutineScript> = {}): RoutineScript => ({
  id: "rs-1",
  status: "active",
  summary: "Avisa os erros novos do Sentry do dia.",
  agreements: 3,
  needed: 3,
  finished: 12,
  escalated: 1,
  createdAt: ago(60 * 24 * 9),
  promotedAt: ago(60 * 24 * 6),
  lastRunAt: ago(60),
  retired: null,
  ...over,
});

const routine = (over: Partial<Routine> = {}): Routine => ({
  id: "rt-sentry",
  name: "Erros do Sentry",
  agentId: ATLAS_ID,
  prompt: "Veja os erros novos do Sentry e avise.",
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
  createdAt: ago(60 * 24 * 10),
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
  lastRun: null,
  recentRuns: [],
  usage: { runs: 0, tokens: 0, costNanoUsd: 0, billedTo: "api" },
  script: script(),
  // Its people turned habits on (off by default); it fires every day, so one fits it.
  scriptsAllowed: true,
  scriptable: true,
  ...over,
});

/**
 * Rotinas on the fake backend with this routine; sending its script back and its switch are recorded and answered as
 * the server does (`fails`: sending it back throws that).
 */
async function open(r: Routine, runs: RoutineRun[] = [], fails?: Error) {
  const base = createFakeApi(seedState());
  const calls: string[] = [];
  const api: ApiClient = {
    ...base,
    routines: {
      ...base.routines,
      list: async () => [structuredClone(r)],
      runs: async () => structuredClone(runs),
      script: async () =>
        r.script ? { ...r.script, code: FAKE_ROUTINE_SCRIPT, tools: FAKE_ROUTINE_SCRIPT_TOOLS } : null,
      undoScript: async (_orgId, id) => {
        calls.push(`undoScript:${id}`);
        if (fails) throw fails;
        if (r.script)
          r.script = { ...r.script, status: "retired", retired: { reason: "undone", at: ago(0), byUserId: null } };
        return structuredClone(r);
      },
      update: async (_orgId, id, patch) => {
        calls.push(`update:${id}:${JSON.stringify(patch)}`);
        // Off, its habit retires and is shown no more: the switch says it.
        if (patch.scriptsAllowed !== undefined) {
          r.scriptsAllowed = patch.scriptsAllowed;
          if (!patch.scriptsAllowed) r.script = null;
        }
        return structuredClone(r);
      },
    },
  };
  await renderApp(`/org/${ORG_ID}/routines`, { api });
  await settle(8);
  const row = screen().getByRole("article", { name: r.name });
  await click(within(row).getByRole("button", { name: r.name }));
  await settle(4);
  return { calls, panel: screen().getByRole("dialog", { name: r.name }) };
}

const section = (panel: HTMLElement) => within(panel).getByRole("region", { name: "Hábito" });

const showRuns = async (panel: HTMLElement) => {
  await act(async () => fireEvent.mouseDown(within(panel).getByRole("tab", { name: /^Execuções/ }), { button: 0 }));
  await settle(3);
  return section(panel);
};

const openActions = async (box: HTMLElement) => {
  const trigger = within(box).getByRole("button", { name: "Mais opções" });
  trigger.focus();
  await act(async () => {
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.keyUp(trigger, { key: "Enter" });
  });
  await settle(2);
  return within(screen().getByRole("menu"));
};

describe("a routine's script on its page", () => {
  test("the example keeps its habit across a rename and remembers turning it off", async () => {
    const api = createFakeApi(seedState());
    scripted()(api);
    const current = async () => (await api.routines.list(ORG_ID)).find((r) => r.scriptable);
    const sample = await current();
    if (!sample?.script) throw new Error("Missing example habit");
    await api.routines.update(ORG_ID, sample.id, { name: "Erros recentes" });
    expect(await current()).toMatchObject({ name: "Erros recentes", script: sample.script, scriptsAllowed: true });
    await api.routines.update(ORG_ID, sample.id, { scriptsAllowed: false });
    expect(await current()).toMatchObject({ script: null, scriptsAllowed: false });
    await api.routines.update(ORG_ID, sample.id, { scriptsAllowed: true });
    expect(await current()).toMatchObject({ script: null, scriptsAllowed: true });
  });

  test("active: since when, what it did alone and handed over; its code; back to the agent, asked once", async () => {
    const { calls, panel } = await open(routine());
    const box = section(panel);
    expect(shownText(box)).toContain("Ativo desde");
    expect(shownText(box)).not.toContain("Virou hábito");
    expect(shownText(box)).not.toContain("concluiu 12");
    expect(within(box).queryByRole("button")).toBeNull();
    const record = await showRuns(panel);
    expect(shownText(record)).toMatch(/Desde .+, concluiu 12 e passou 1 para Atlas/);
    expect(within(record).queryByRole("switch")).toBeNull();

    await click((await openActions(record)).getByRole("menuitem", { name: "Ver o código" }));
    await settle(4);
    const code = screen().getByRole("dialog", { name: "Hábito de “Erros do Sentry”" });
    expect(code.textContent).toContain("Avisa os erros novos do Sentry do dia.");
    expect(code.textContent).toContain("Lê: sentry_list_issues");
    expect(code.textContent).toContain('tools.sentry_list_issues({ query: "is:unresolved age:-24h" })');
    await click(within(code).getByRole("button", { name: "Fechar" }));
    await settle(2);

    await click((await openActions(section(panel))).getByRole("menuitem", { name: "Voltar ao agente" }));
    await settle(2);
    const ask = screen().getByRole("dialog", { name: "Devolver “Erros do Sentry” ao agente?" });
    expect(ask.textContent).toContain("Atlas volta a fazer todas as execuções, com IA, e não cria hábito por 30 dias.");
    await click(within(ask).getByRole("button", { name: "Voltar ao agente" }));
    await settle(6);
    expect(calls).toEqual(["undoScript:rt-sentry"]);
    expect(screen().getByText("A rotina voltou para o agente.")).toBeTruthy();
    const after = section(screen().getByRole("dialog", { name: "Erros do Sentry" }));
    expect(after.textContent).toContain("De volta com Atlas");
    expect(after.textContent).toContain("Alguém devolveu a rotina ao agente");
    // Back with its agent: nothing more to send back.
    expect(within(after).queryByRole("button")).toBeNull();
  });

  test("tested beside the agent: how many runs matched, and Parar o teste for who manages it", async () => {
    const { calls, panel } = await open(
      routine({ script: script({ status: "shadow", agreements: 1, promotedAt: null }) }),
    );
    const box = section(panel);
    expect(box.textContent).toContain("Testando um hábito");
    expect(shownText(box)).not.toContain("1 de 3 execuções");
    const record = await showRuns(panel);
    expect(shownText(record)).toContain("O hábito deu o mesmo resultado que Atlas em 1 de 3 execuções");
    await click((await openActions(record)).getByRole("menuitem", { name: "Parar o teste" }));
    await settle(2);
    const ask = screen().getByRole("dialog", { name: "Parar o teste do hábito de “Erros do Sentry”?" });
    await click(within(ask).getByRole("button", { name: "Parar o teste" }));
    await settle(6);
    expect(calls).toEqual(["undoScript:rt-sentry"]);
    expect(screen().getByText("Teste do hábito parado.")).toBeTruthy();
  });

  // The words are the app's for every failed write (its query client's), not this dialog's own.
  test("a way back that fails says so, and the habit stays as it was", async () => {
    const { calls, panel } = await open(routine(), [], new Error("connection reset"));
    await showRuns(panel);
    await click((await openActions(section(panel))).getByRole("menuitem", { name: "Voltar ao agente" }));
    await settle(2);
    const ask = screen().getByRole("dialog", { name: "Devolver “Erros do Sentry” ao agente?" });
    await click(within(ask).getByRole("button", { name: "Voltar ao agente" }));
    await settle(6);
    expect(calls).toEqual(["undoScript:rt-sentry"]);
    expect(screen().getByText("Algo deu errado. Tente de novo.")).toBeTruthy();
    expect(screen().queryByText("A rotina voltou para o agente.")).toBeNull();
    // The question stays open, to try again or cancel; the habit is as it was.
    const still = screen().getByRole("dialog", { name: "Devolver “Erros do Sentry” ao agente?" });
    await click(within(still).getByRole("button", { name: "Cancelar" }));
    await settle(2);
    expect(shownText(section(screen().getByRole("dialog", { name: "Erros do Sentry" })))).toContain("concluiu 12");
  });

  test("who reads the routine but may not change it sees the code, never the way back; who can't read it, neither", async () => {
    const reader = await open(routine({ canManage: false }));
    expect(within(reader.panel).queryByRole("switch", { name: "Pode virar hábito" })).toBeNull();
    const actions = await openActions(await showRuns(reader.panel));
    expect(actions.getByRole("menuitem", { name: "Ver o código" })).toBeTruthy();
    expect(actions.queryByRole("menuitem", { name: "Voltar ao agente" })).toBeNull();
    cleanup();
    const outsider = await open(routine({ canManage: false, script: script({ summary: null }) }));
    const box = await showRuns(outsider.panel);
    expect(box.textContent).toContain("Virou hábito");
    expect(within(box).queryByRole("button")).toBeNull();
  });

  test("a routine no habit fits, without one, has no section", async () => {
    const { panel } = await open(routine({ script: null, scriptable: false }));
    expect(within(panel).queryByRole("region", { name: "Hábito" })).toBeNull();
  });
});

describe("Pode virar hábito", () => {
  test("a routine a habit fits, as every new one is: the switch off, and what turning it on lets its agent do", async () => {
    const { panel } = await open(routine({ scriptsAllowed: false, script: null }));
    const box = section(panel);
    expect(within(box).getByRole("switch", { name: "Pode virar hábito" }).getAttribute("aria-checked")).toBe("false");
    expect(shownText(box)).toContain("Deixe Atlas automatizar tarefas repetitivas.");
    expect(shownText(box)).not.toContain("Quando o trabalho se repete");
    expect(within(box).queryByRole("button")).toBeNull();
  });

  test("the switch is the only action, and reading the history leaves it unchanged", async () => {
    const { calls, panel } = await open(routine());
    await showRuns(panel);
    await act(async () => fireEvent.mouseDown(within(panel).getByRole("tab", { name: "Detalhes" }), { button: 0 }));
    await settle(3);
    const box = section(panel);
    expect(shownText(box)).toContain("Ativo desde");
    expect(shownText(box)).not.toContain("concluiu 12");
    expect(within(box).queryByRole("button")).toBeNull();
    expect(within(box).getAllByRole("switch")).toHaveLength(1);
    expect(within(box).getByRole("switch", { name: "Pode virar hábito" }).getAttribute("aria-checked")).toBe("true");
    expect(calls).toEqual([]);
  });

  test("turned off: its habit stops at once and its agent does every run; on again, it may make one", async () => {
    const { calls, panel } = await open(routine());
    await click(within(section(panel)).getByRole("switch", { name: "Pode virar hábito" }));
    await settle(6);
    expect(calls).toEqual(['update:rt-sentry:{"scriptsAllowed":false}']);
    const off = section(screen().getByRole("dialog", { name: "Erros do Sentry" }));
    expect(off.textContent).not.toContain("Ativo desde");
    expect(within(off).queryByRole("button")).toBeNull();
    const toggle = within(off).getByRole("switch", { name: "Pode virar hábito" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");

    await click(toggle);
    await settle(6);
    expect(calls.at(-1)).toBe('update:rt-sentry:{"scriptsAllowed":true}');
    const on = within(section(screen().getByRole("dialog", { name: "Erros do Sentry" }))).getByRole("switch", {
      name: "Pode virar hábito",
    });
    expect(on.getAttribute("aria-checked")).toBe("true");
  });

  test("who only reads the routine sees nothing of habits off; where none fits, nobody does", async () => {
    const reader = await open(routine({ scriptsAllowed: false, canManage: false, script: null }));
    expect(within(reader.panel).queryByRole("region", { name: "Hábito" })).toBeNull();
    cleanup();
    const weekly = await open(routine({ scriptsAllowed: true, scriptable: false, script: null }));
    expect(within(weekly.panel).queryByRole("region", { name: "Hábito" })).toBeNull();
  });
});

describe("what each run's script did, in the routine's history", () => {
  test("alone without AI, handed to the agent, or tested beside it", async () => {
    const run = (mins: number, mark: RoutineRun["script"]) =>
      routineRun({ at: ago(mins), status: "silent", summary: "", script: mark });
    const { panel } = await open(routine(), [
      run(60, { mode: "active", outcome: "silent" }),
      run(60 * 25, { mode: "active", outcome: "escalate" }),
      run(60 * 49, { mode: "shadow", outcome: "silent", verdict: "agreed" }),
      run(60 * 73, undefined),
      run(60 * 97, { mode: "active", outcome: "silent", choices: 1 }),
    ]);
    await act(async () => fireEvent.mouseDown(within(panel).getByRole("tab", { name: /^Execuções/ }), { button: 0 }));
    await settle(2);
    const items = within(panel).getAllByRole("listitem");
    expect(items[0]?.textContent).toContain("Feita por hábito, sem IA");
    expect(items[1]?.textContent).toContain("O hábito passou ao agente");
    expect(items[2]?.textContent).toContain("O hábito rodou junto com o agente e bateu");
    expect(items[3]?.textContent).not.toContain("hábito");
    expect(items[4]?.textContent).toContain("Feita por hábito com ajuda da IA");
    expect(items[4]?.textContent).not.toContain("sem IA");
  });
});
