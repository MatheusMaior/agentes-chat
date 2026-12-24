import { expect, test } from "bun:test";
import { ptBR } from "@agenteschat/i18n";
import i18next from "i18next";
import { ASIDE_CALLS, applyChannelEvent, emptyStreams, runsInChannel, workRunOf } from "../src/index";
import { WORK_RECENT_STEPS, workNow } from "../src/lib/work";

const i18n = i18next.createInstance();
await i18n.init({ lng: "pt-BR", resources: { "pt-BR": { translation: ptBR } }, interpolation: { escapeValue: false } });
const t = i18n.t;

type Ev = Parameters<typeof applyChannelEvent>[1];
const base = { channelId: "c1", threadId: "m1", runId: "r1", agentId: "ada" };
const call = (id: string, tool: string, said?: string) =>
  ({ type: "agent.tool", ...base, tool, toolUseId: id, ...(said ? { said } : {}) }) as Ev;
const ended = (id: string) => ({ type: "agent.tool", ...base, tool: null, toolUseId: id }) as Ev;
const moved = { type: "agent.idle", ...base, background: true } as Ev;

const play = (events: Ev[]) => events.reduce((s, e) => applyChannelEvent(s, e), emptyStreams);

test("long work keeps what it does aside: no row, and its line says the step it is on, in place", () => {
  let s = play([call("a", "web_search"), moved]);
  expect(runsInChannel(s, "c1")).toEqual([]);
  expect(workNow(t, workRunOf(s, "r1"), "pt-BR")?.now).toBe("Pesquisando na web…");
  s = play([call("a", "web_search"), moved, ended("a"), call("b", "browser_open", "Vou abrir o painel de vendas")]);
  expect(runsInChannel(s, "c1")).toEqual([]);
  const line = workNow(t, workRunOf(s, "r1"), "pt-BR");
  expect(line?.now).toBe("“Vou abrir o painel de vendas”");
  // The steps before the one it is on, for the line to open.
  expect(line?.recent).toEqual(["Pesquisou na web"]);
});

test("its line keeps the latest steps only, and goes when the run ends", () => {
  const calls = Array.from({ length: ASIDE_CALLS + 5 }, (_, i) => [call(`c${i}`, "web_search"), ended(`c${i}`)]).flat();
  let s = play([moved, ...calls]);
  expect(workRunOf(s, "r1")?.work?.length).toBe(ASIDE_CALLS);
  expect(workNow(t, workRunOf(s, "r1"), "pt-BR")?.recent.length).toBeLessThanOrEqual(WORK_RECENT_STEPS);
  // A pause between its turns keeps what it last did. The server flags a work run's events, its end too.
  s = applyChannelEvent(s, moved);
  expect(workRunOf(s, "r1")).toBeDefined();
  s = applyChannelEvent(s, { type: "run.finished", ...base, background: true, status: "done" } as Ev);
  expect(workRunOf(s, "r1")).toBeUndefined();
});

test("a work run's flagged end drops it aside, after pauses between its turns; a canceled one too", () => {
  const turns = [call("a", "web_search"), moved, ended("a"), call("b", "browser_open"), moved];
  let s = play([...turns, { type: "run.finished", ...base, background: true, status: "done" } as Ev]);
  expect(workRunOf(s, "r1")).toBeUndefined();
  s = play([...turns, { type: "run.canceled", ...base, background: true } as Ev]);
  expect(workRunOf(s, "r1")).toBeUndefined();
  // Its end the first event that flags it: its row goes and nothing stays aside.
  s = play([call("a", "web_search"), { type: "run.finished", ...base, background: true, status: "done" } as Ev]);
  expect(runsInChannel(s, "c1")).toEqual([]);
  expect(workRunOf(s, "r1")).toBeUndefined();
});

test("between calls with nothing to say, no live line: its last update says more than 'Pensando…'", () => {
  const s = play([moved, { type: "agent.thinking", ...base } as Ev]);
  expect(workNow(t, workRunOf(s, "r1"), "pt-BR")).toBeNull();
  expect(workNow(t, undefined, "pt-BR")).toBeNull();
});
