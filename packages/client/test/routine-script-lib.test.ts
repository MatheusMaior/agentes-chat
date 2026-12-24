import { describe, expect, test } from "bun:test";
import { resources } from "@agenteschat/i18n";
import i18next, { type TFunction } from "i18next";
import type { Routine, RoutineScript } from "../src/api/types";
import {
  doneByScript,
  habitShown,
  habitStatus,
  routineScriptWords,
  runScriptLine,
  scriptChoices,
} from "../src/lib/routine-script";

/** ADR 0317: a routine's script in words, on its page and on each run. */

function translator(lng: string): TFunction {
  const i18n = i18next.createInstance();
  void i18n.init({ lng, fallbackLng: "en", resources, initAsync: false, interpolation: { escapeValue: false } });
  return i18n.t.bind(i18n) as TFunction;
}
const en = translator("en");
const pt = translator("pt-BR");

const script = (over: Partial<RoutineScript> = {}): RoutineScript => ({
  id: "rs-1",
  status: "shadow",
  summary: "Says when the Pro plan's price changes.",
  agreements: 1,
  needed: 3,
  finished: 0,
  escalated: 0,
  createdAt: "2026-12-01T12:00:00Z",
  promotedAt: null,
  lastRunAt: null,
  retired: null,
  ...over,
});

test("the permission shows a single short line, leaving run counts for the history", () => {
  expect(habitStatus(pt, null, "Lia", "pt-BR")).toBe("Deixe Lia automatizar tarefas repetitivas.");
  expect(habitStatus(pt, script(), "Lia", "pt-BR")).toBe("Testando um hábito");
  const active = script({ status: "active", finished: 12, promotedAt: "2026-12-03T12:00:00Z" });
  expect(habitStatus(pt, active, "Lia", "pt-BR")).toMatch(/^Ativo desde .*3/);
  expect(habitStatus(en, script({ status: "retired" }), "Lia", "en")).toBe("Back with Lia");
});

describe("a routine's script on its page", () => {
  test("in shadow: how many of its runs matched the agent's so far", () => {
    expect(routineScriptWords(en, script(), "Lia", "en")).toEqual({
      title: "Testing a habit",
      line: "The habit matched Lia on 1 of 3 runs",
    });
    expect(routineScriptWords(pt, script({ agreements: 2 }), "Lia", "pt-BR").line).toBe(
      "O hábito deu o mesmo resultado que Lia em 2 de 3 execuções",
    );
  });

  test("active: since when, what it did alone and what it handed to the agent", () => {
    const active = script({ status: "active", promotedAt: "2026-12-03T12:00:00Z", finished: 12, escalated: 1 });
    const words = routineScriptWords(en, active, "Lia", "en");
    expect(words.title).toBe("Became a habit");
    expect(words.line).toMatch(/^Since .*3.*, it completed 12 and handed 1 to Lia$/);
  });

  test("active: a count still at zero is left unsaid", () => {
    const line = (finished: number, escalated: number) =>
      routineScriptWords(
        pt,
        script({ status: "active", promotedAt: "2026-12-03T12:00:00Z", finished, escalated }),
        "Clara",
        "pt-BR",
      ).line;
    expect(line(5, 0)).toMatch(/^Desde .*3.*, concluiu 5$/);
    expect(line(0, 2)).toMatch(/^Desde .*3.*, passou 2 para Clara$/);
    expect(line(0, 0)).toMatch(/^Ativo desde .*3.*$/);
    expect(line(5, 2)).toMatch(/, concluiu 5 e passou 2 para Clara$/);
  });

  test("retired: back with the agent, and why, with a word for a reason it doesn't know", () => {
    const retired = (reason: string) =>
      routineScriptWords(
        en,
        script({ status: "retired", retired: { reason, at: "2026-12-05T12:00:00Z", byUserId: null } }),
        "Lia",
        "en",
      );
    expect(retired("undone")).toEqual({ title: "Back with Lia", line: "Someone sent it back to its agent" });
    expect(retired("disagreed").line).toBe("The habit didn't do a run as Lia did, so it stopped");
    expect(retired("failing").line).toBe("The habit failed, so it stopped");
    expect(retired("off").line).toBe("Habits were turned off for this routine");
    expect(retired("from_the_future").line).toBe("The habit stopped");
  });
});

describe("what a routine's page shows of its habit", () => {
  type Shown = Pick<Routine, "script" | "scriptsAllowed" | "scriptable" | "canManage">;
  /** A routine a habit fits, as a new one is: habits off. */
  const page = (over: Partial<Shown> = {}): Shown => ({
    script: null,
    scriptsAllowed: false,
    scriptable: true,
    canManage: true,
    ...over,
  });

  test("its switch, off by default, for who changes a routine a habit fits, and its state once habits are on", () => {
    expect(habitShown(page())).toEqual({ script: null, toggle: true, allowed: false });
    expect(habitShown(page({ scriptsAllowed: true }))).toEqual({ script: null, toggle: true, allowed: true });
    const testing = script();
    expect(habitShown(page({ scriptsAllowed: true, script: testing }))).toEqual({
      script: testing,
      toggle: true,
      allowed: true,
    });
    // Turned off: no state, whatever went before; the switch says it.
    expect(habitShown(page({ script: testing }))).toEqual({ script: null, toggle: true, allowed: false });
  });

  test("only the live habit offers actions in the run history, respecting the viewer's access", () => {
    const record = (over: Partial<Shown>) => scriptChoices(page({ scriptsAllowed: true, script: script(), ...over }));
    expect(record({})).toMatchObject({ read: true, back: "stopTest" });
    expect(record({ script: script({ status: "active" }) })).toMatchObject({ read: true, back: "undo" });
    expect(record({ canManage: false })).toMatchObject({ read: true, back: null, toggle: false });
    expect(record({ canManage: false, script: script({ summary: null }) })).toMatchObject({ read: false, back: null });
    expect(record({ script: script({ status: "retired" }) })).toMatchObject({ read: false, back: null });
    expect(record({ scriptsAllowed: false })).toMatchObject({ script: null, read: false, back: null });
  });

  test("nothing where no habit fits; who only reads the routine sees its habit alone, never the switch", () => {
    expect(habitShown(page({ scriptable: false }))).toBeNull();
    expect(habitShown(page({ scriptable: false, scriptsAllowed: true }))).toBeNull();
    // A habit it has keeps its switch where it no longer fits (its schedule slowed down).
    expect(habitShown(page({ scriptable: false, scriptsAllowed: true, script: script() }))?.toggle).toBe(true);
    expect(habitShown(page({ canManage: false }))).toBeNull();
    expect(habitShown(page({ canManage: false, scriptsAllowed: true }))).toBeNull();
    expect(habitShown(page({ canManage: false, scriptsAllowed: true, script: script() }))).toEqual({
      script: script(),
      toggle: false,
      allowed: true,
    });
  });
});

describe("what a run's script did", () => {
  test("none: no line", () => {
    expect(runScriptLine(en, undefined)).toBeNull();
    expect(doneByScript(undefined)).toBe(false);
  });

  test("active: alone without AI, or the agent took it", () => {
    expect(runScriptLine(en, { mode: "active", outcome: "report" })).toBe("Done by habit, without AI");
    expect(runScriptLine(en, { mode: "active", outcome: "silent" })).toBe("Done by habit, without AI");
    expect(doneByScript({ mode: "active", outcome: "silent" })).toBe(true);
    expect(runScriptLine(en, { mode: "active", outcome: "escalate" })).toBe("The habit handed it to the agent");
    expect(runScriptLine(en, { mode: "active", outcome: "error" })).toBe("The habit failed, and the agent did it");
    expect(doneByScript({ mode: "active", outcome: "escalate" })).toBe(false);
  });

  test("a habit that asked the judge credits AI in the history", () => {
    for (const outcome of ["silent", "report"] as const) {
      const run = { mode: "active" as const, outcome, choices: 2 };
      expect(doneByScript(run)).toBe(false);
      expect(runScriptLine(en, run)).toBe("Done by habit with AI assistance");
      expect(runScriptLine(pt, run)).toBe("Feita por hábito com ajuda da IA");
    }
  });

  test("tested beside the agent: matched, didn't, failed, or proved nothing", () => {
    expect(runScriptLine(en, { mode: "shadow", outcome: "silent", verdict: "agreed" })).toBe(
      "The habit ran beside the agent and matched",
    );
    expect(runScriptLine(en, { mode: "recheck", outcome: "report", verdict: "disagreed" })).toBe(
      "The habit ran beside the agent and didn't match",
    );
    expect(runScriptLine(en, { mode: "shadow", outcome: "error" })).toBe("The habit failed beside the agent");
    expect(runScriptLine(en, { mode: "shadow", outcome: "escalate" })).toBe("The habit ran beside the agent");
    expect(doneByScript({ mode: "recheck", outcome: "report", verdict: "agreed" })).toBe(false);
  });
});
