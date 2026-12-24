import { afterAll, beforeEach, expect, test } from "bun:test";
import { WIDGET_SUMMARY_MAX } from "../src/dashboards/refresh";
import { MAX_HAND_OFF } from "../src/hand-off";
import {
  checkScript,
  runScript,
  SCRIPT_LIMITS,
  type ScriptAnswer,
  ScriptError,
  type ScriptHost,
  sandboxHealth,
  setScriptSliceMs,
} from "../src/routine-scripts/sandbox";

// Every runtime made here was freed: no handle was left open, whatever the script did.
afterAll(() => expect(sandboxHealth.disposeFailures).toBe(0));

// The slice is wall time a loaded runner's pause can trip: only its own test holds scripts to it.
beforeEach(() => setScriptSliceMs(SCRIPT_LIMITS.wallMs));
afterAll(() => setScriptSliceMs());

test("a script's report is held to hand_off's own limit, and a widget's summary to update_widget's", () => {
  expect(SCRIPT_LIMITS.reportChars).toBe(MAX_HAND_OFF);
  expect(SCRIPT_LIMITS.updateSummaryChars).toBe(WIDGET_SUMMARY_MAX);
});

const times = { now: "2026-12-16T12:00:00.000Z", dueAt: "2026-12-16T12:00:00.000Z", lastRunAt: null };

/** A host whose tools answer from a table, counting calls and how many were out at once. */
function hostOf(answers: Record<string, (input: Record<string, unknown>) => ScriptAnswer | Promise<ScriptAnswer>>) {
  const seen: { name: string; input: Record<string, unknown> }[] = [];
  let out = 0;
  let most = 0;
  const host: ScriptHost = {
    tools: Object.keys(answers),
    async call(name, input) {
      seen.push({ name, input });
      out++;
      most = Math.max(most, out);
      try {
        const answer = answers[name];
        if (!answer) throw new Error(`no ${name}`);
        return await answer(input);
      } finally {
        out--;
      }
    },
  };
  return { host, seen, most: () => most };
}

const issues = (ids: number[]): ScriptAnswer => ({
  text: JSON.stringify({ issues: ids.map((id) => ({ id, title: `Erro ${id}` })) }),
  isError: false,
});

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ScriptError) return error;
    throw error;
  }
  throw new Error("it did not fail");
}

const WATCH = `export default async function ({ tools, state, report, silent }) {
  const { issues } = (await tools.list_issues({ status: "open" })).json();
  const seen = new Set(state.seen ?? []);
  const fresh = issues.filter((i) => !seen.has(i.id));
  state.seen = issues.map((i) => i.id);
  if (fresh.length === 0) return silent(issues.length + " open, none new");
  return report("New: " + fresh.map((i) => i.title).join(", "));
}`;

test("a script reads through its tools, keeps its state and reports what is new", async () => {
  const { host, seen } = hostOf({ list_issues: () => issues([1, 2, 3]) });
  const first = await runScript(WATCH, { state: { seen: [1] }, times, host });
  expect(first.ending).toEqual({ kind: "report", message: "New: Erro 2, Erro 3" });
  expect(first.state).toEqual({ seen: [1, 2, 3] });
  expect(first.calls).toEqual(["list_issues"]);
  expect(seen).toEqual([{ name: "list_issues", input: { status: "open" } }]);

  const again = await runScript(WATCH, { state: first.state, times, host });
  expect(again.ending).toEqual({ kind: "silent", note: "3 open, none new" });
});

test("escalate hands the agent its reason and facts", async () => {
  const { host } = hostOf({ list_issues: () => issues([7]) });
  const run = await runScript(
    `export default async ({ tools, escalate }) => {
      const { issues } = (await tools.list_issues()).json();
      return escalate("a spike needs judgment", { issues, count: issues.length });
    }`,
    { state: {}, times, host },
  );
  expect(run.ending).toEqual({
    kind: "escalate",
    reason: "a spike needs judgment",
    facts: { issues: [{ id: 7, title: "Erro 7" }], count: 1 },
  });
});

test("a tool's error, an answer that isn't JSON and an unknown tool all fail the firing", async () => {
  const broken = hostOf({ list_issues: () => ({ text: "upstream timeout", isError: true }) });
  const tool = await failure(runScript(WATCH, { state: {}, times, host: broken.host }));
  expect(tool.code).toBe("script.tool");
  expect(tool.readFailed).toBe(true);
  expect(tool.message).toContain("list_issues failed: upstream timeout");

  const unavailable = hostOf({
    list_issues: () => {
      throw new Error("upstream timeout");
    },
  });
  const rejected = await failure(runScript(WATCH, { state: {}, times, host: unavailable.host }));
  expect(rejected.code).toBe("script.threw");
  expect(rejected.readFailed).toBe(true);

  const prose = hostOf({ list_issues: () => ({ text: "There are 3 issues.", isError: false }) });
  const notJson = await failure(runScript(WATCH, { state: {}, times, host: prose.host }));
  expect(notJson.code).toBe("script.threw");
  expect(notJson.readFailed).toBe(false);
  expect(notJson.message).toContain("is not JSON");

  const cutShort = hostOf({ list_issues: () => ({ text: '{"issues": [1, 2\n[truncated]', isError: false }) });
  expect((await failure(runScript(WATCH, { state: {}, times, host: cutShort.host }))).message).toContain(
    "cut before its end",
  );

  const none = hostOf({ list_issues: () => issues([]) });
  const unknown = await failure(
    runScript(`export default async ({ tools }) => tools.send_email({ to: "x@example.com" })`, {
      state: {},
      times,
      host: none.host,
    }),
  );
  expect(unknown.code).toBe("script.threw");
  expect(unknown.readFailed).toBe(false);
  expect(unknown.message).toContain("There is no tool send_email here");

  const fake = await failure(
    runScript(
      `export default async ({ tools }) => {
    await tools.list_issues({});
    throw Object.assign(new Error("timeout"), { name: "ToolError" });
  }`,
      { state: {}, times, host: none.host },
    ),
  );
  expect(fake.code).toBe("script.tool");
  expect(fake.readFailed).toBe(false);
});

test("silence after a read that failed goes to the agent, its state as it came in", async () => {
  const { host } = hostOf({ list_issues: () => ({ text: "Service unavailable", isError: true }) });
  const ran = await runScript(
    `export default async function ({ tools, state, silent }) {
      state.checked = true;
      try { await tools.list_issues({}); } catch { return silent("nada novo"); }
      return silent("ok");
    }`,
    { state: { seen: [1] }, times, host },
  );
  expect(ran.ending).toEqual({
    kind: "escalate",
    reason: "A read failed (list_issues) and the script stayed silent: nada novo",
    facts: null,
  });
  expect(ran.state).toEqual({ seen: [1] });
});

test("however a read failed, a script that caught it can't stay silent: the agent gets the firing", async () => {
  const caught = (read: string) => `export default async function ({ tools, ai, state, silent }) {
    state.checked = true;
    try { ${read}; } catch { return silent("nada novo"); }
    return silent("ok");
  }`;
  const { host } = hostOf({
    list_issues: () => {
      throw new Error("socket hang up");
    },
  });
  const failed: [read: string, named: string][] = [
    // The call itself threw.
    ["await tools.list_issues({})", "list_issues"],
    // No such tool here (its agent lost it, or a name the script made up, cut where it is named).
    ["await tools.send_email({})", "send_email"],
    [`await tools["${"x".repeat(120)}"]({})`, `${"x".repeat(79)}…`],
    // Arguments refused before any call: too long, or not one object.
    [`await tools.list_issues({ q: "x".repeat(${SCRIPT_LIMITS.inputChars}) })`, "list_issues"],
    ['await tools.list_issues("open")', "list_issues"],
    // A choice with no judge to ask, or asked without a list.
    ['await ai.choose("Urgente?", ["sim", "não"])', "ai.choose"],
    ['await ai.choose("Urgente?", "sim")', "ai.choose"],
  ];
  for (const [read, named] of failed) {
    const ran = await runScript(caught(read), { state: { seen: [1] }, times, host });
    expect(ran.ending).toEqual({
      kind: "escalate",
      reason: `A read failed (${named}) and the script stayed silent: nada novo`,
      facts: null,
    });
    expect(ran.state).toEqual({ seen: [1] });
  }
});

const RANK = `export default async function ({ tools, state, update, shown }) {
  const { issues } = (await tools.list_issues({})).json();
  state.before = shown ? shown.rows.length : 0;
  return update({ kind: "rank", rows: issues.map((i) => ({ label: i.title, value: i.id })) }, "  " + issues.length + "   open ");
}`;

test("a widget's script ends in update(data, summary), sees what the widget showed and keeps its state", async () => {
  const { host } = hostOf({ list_issues: () => issues([3, 1]) });
  const shown = { kind: "rank", rows: [{ label: "Erro 9", value: 9 }] };
  const ran = await runScript(RANK, { state: {}, times, host, widget: { shown } });
  expect(ran.ending).toEqual({
    kind: "update",
    data: {
      kind: "rank",
      rows: [
        { label: "Erro 3", value: 3 },
        { label: "Erro 1", value: 1 },
      ],
    },
    summary: "2 open",
  });
  expect(ran.state).toEqual({ before: 1 });
  // Nothing shown yet: null.
  expect((await runScript(RANK, { state: {}, times, host, widget: { shown: null } })).state).toEqual({ before: 0 });
  // Its history line is update_widget's length at most.
  const long = await runScript(
    `export default async ({ update }) => update({ kind: "kpi", value: 1 }, "x".repeat(${SCRIPT_LIMITS.updateSummaryChars + 50}))`,
    { state: {}, times, host, widget: { shown: null } },
  );
  expect(long.ending.kind === "update" && long.ending.summary.length).toBe(SCRIPT_LIMITS.updateSummaryChars);
});

test("each kind of routine keeps its own endings, and a widget's data must be a plain object", async () => {
  const { host } = hostOf({});
  const widget = { shown: null };
  const report = await failure(
    runScript("export default async ({ report }) => report('oi');", { state: {}, times, host, widget }),
  );
  expect(report.message).toContain("never report()");
  const silent = await failure(
    runScript("export default async ({ silent }) => silent();", { state: {}, times, host, widget }),
  );
  expect(silent.message).toContain("never silent()");
  const update = await failure(
    runScript("export default async ({ update }) => update({ kind: 'kpi', value: 1 }, 'x');", {
      state: {},
      times,
      host,
    }),
  );
  expect(update.message).toContain("update() is a widget's");
  // A routine's script has no `shown`; a widget's no `report`.
  const seen = await runScript(
    "export default async (sdk) => sdk.escalate(String('shown' in sdk) + ' ' + typeof sdk.report);",
    {
      state: {},
      times,
      host,
    },
  );
  expect(seen.ending).toMatchObject({ kind: "escalate", reason: "false function" });
  const none = await failure(runScript("export default async () => null;", { state: {}, times, host, widget }));
  expect(none).toMatchObject({
    code: "script.ending",
    message: "A widget's script must return update(data, summary) or escalate(reason, facts).",
  });
  for (const data of ["5", "[1, 2]", "null", "'kpi'"]) {
    const bad = await failure(
      runScript(`export default async ({ update }) => update(${data}, "x");`, { state: {}, times, host, widget }),
    );
    expect(bad.code).toBe("script.ending");
  }
  const cycle = await failure(
    runScript(
      "export default async ({ update }) => { const d = { kind: 'kpi' }; d.self = d; return update(d, 'x'); };",
      {
        state: {},
        times,
        host,
        widget,
      },
    ),
  );
  expect(cycle).toMatchObject({ code: "script.ending", message: "update()'s data must be plain JSON." });
  const big = await failure(
    runScript(
      `export default async ({ update }) => update({ kind: "list", rows: "x".repeat(${SCRIPT_LIMITS.dataChars}) }, "x");`,
      {
        state: {},
        times,
        host,
        widget,
      },
    ),
  );
  expect(big.code).toBe("script.ending");
});

test("a widget updated after a read that failed goes to the agent, its state as it came in", async () => {
  const { host } = hostOf({ list_issues: () => ({ text: "Service unavailable", isError: true }) });
  const ran = await runScript(
    `export default async function ({ tools, state, update }) {
      state.checked = true;
      let issues = [];
      try { issues = (await tools.list_issues({})).json().issues; } catch {}
      return update({ kind: "kpi", value: issues.length }, "0 open");
    }`,
    { state: { seen: [1] }, times, host, widget: { shown: { kind: "kpi", value: 4 } } },
  );
  expect(ran.ending).toEqual({
    kind: "escalate",
    reason: "A read failed (list_issues) and the script updated the widget all the same",
    facts: null,
  });
  expect(ran.state).toEqual({ seen: [1] });
});

test("structured data stands in when the text isn't JSON", async () => {
  const { host } = hostOf({ count_orders: () => ({ text: "12 orders today.", data: { count: 12 }, isError: false }) });
  const run = await runScript(
    `export default async ({ tools, report }) => report("Orders: " + (await tools.count_orders()).json().count)`,
    { state: {}, times, host },
  );
  expect(run.ending).toEqual({ kind: "report", message: "Orders: 12" });
});

test("bad scripts and bad endings are refused with why", async () => {
  expect((await failure(checkScript("export default async function ("))).code).toBe("script.invalid");
  expect((await failure(checkScript("export const x = 1;"))).code).toBe("script.invalid");
  expect((await failure(checkScript(""))).code).toBe("script.invalid");
  expect((await failure(checkScript("x".repeat(SCRIPT_LIMITS.codeChars + 1)))).code).toBe("script.invalid");
  await checkScript("export default async () => null;");

  const { host } = hostOf({});
  expect((await failure(runScript("export default async () => 42;", { state: {}, times, host }))).code).toBe(
    "script.ending",
  );
  expect(
    (await failure(runScript("export default async ({ report }) => report('  ');", { state: {}, times, host }))).code,
  ).toBe("script.ending");
  expect(
    (await failure(runScript("export default async ({ escalate }) => escalate('');", { state: {}, times, host }))).code,
  ).toBe("script.ending");
  const long = await failure(
    runScript(`export default async ({ report }) => report("x".repeat(${SCRIPT_LIMITS.reportChars + 1}));`, {
      state: {},
      times,
      host,
    }),
  );
  expect(long.code).toBe("script.ending");
  expect(
    (await failure(runScript("export default async () => { throw new Error('boom'); };", { state: {}, times, host })))
      .message,
  ).toContain("boom");
});

test("its state must stay small plain JSON", async () => {
  const { host } = hostOf({});
  const cycle = await failure(
    runScript("export default async ({ state, silent }) => { state.me = state; return silent(); };", {
      state: {},
      times,
      host,
    }),
  );
  expect(cycle.code).toBe("script.state");
  const big = await failure(
    runScript(
      `export default async ({ state, silent }) => { state.blob = "x".repeat(${SCRIPT_LIMITS.stateChars}); return silent(); };`,
      { state: {}, times, host },
    ),
  );
  expect(big.code).toBe("script.state");
});

/** Fills its memory with long strings, as fast as it can: QuickJS's own limit counted these blocks, never their bytes. */
const FILL = "export default async () => { const xs = []; for (;;) xs.push('x'.repeat(1e5) + xs.length); };";

test("time, memory, stack and calls are bounded", async () => {
  const { host } = hostOf({ list_issues: () => issues([1]) });
  const loop = await failure(runScript("export default async () => { while (true) {} };", { state: {}, times, host }));
  expect(loop.code).toBe("script.limit");
  // Out of memory itself, long before any time limit.
  for (const code of [
    FILL,
    "export default async () => { const xs = []; for (;;) xs.push(new Array(1e5).fill(1)); };",
  ]) {
    const started = performance.now();
    const memory = await failure(runScript(code, { state: {}, times, host }));
    expect(memory.code).toBe("script.limit");
    expect(memory.message).toContain("out of memory");
    expect(performance.now() - started).toBeLessThan(SCRIPT_LIMITS.cpuMs);
  }
  const stack = await failure(
    runScript("export default async () => { const f = () => f(); return f(); };", { state: {}, times, host }),
  );
  expect(stack.code).toBe("script.limit");
  const many = await failure(
    runScript(
      `export default async ({ tools, silent }) => { for (let i = 0; i < ${SCRIPT_LIMITS.calls + 1}; i++) await tools.list_issues(); return silent(); };`,
      { state: {}, times, host },
    ),
  );
  expect(many.code).toBe("script.limit");
  // The module goes on serving the next firing.
  const after = await runScript("export default async ({ silent }) => silent('still here');", {
    state: {},
    times,
    host,
  });
  expect(after.ending).toEqual({ kind: "silent", note: "still here" });
});

test("each firing has a memory of its own: one that fills it leaves the others and the next theirs", async () => {
  let answer = () => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const { host } = hostOf({
    list_issues: async () => {
      await answered;
      return issues([1]);
    },
  });
  // About 24 MiB, more than a shared memory would leave once another firing filled it.
  const HOLD = `export default async ({ tools, silent }) => {
    const keep = [];
    for (let i = 0; i < 240; i++) keep.push("x".repeat(1e5) + i);
    await tools.list_issues();
    return silent(String(keep.length));
  };`;
  const holding = runScript(HOLD, { state: {}, times, host });
  const filled = await failure(runScript(FILL, { state: {}, times, host }));
  expect(filled.message).toContain("out of memory");
  answer();
  expect((await holding).ending).toEqual({ kind: "silent", note: "240" });
  expect((await runScript(HOLD, { state: {}, times, host })).ending).toEqual({ kind: "silent", note: "240" });
});

test("a script never holds the server's thread long at a stretch, nor too long in all", async () => {
  const { host } = hostOf({ list_issues: () => issues([1]) });
  const busy = (ms: number) =>
    runScript(
      `export default async ({ tools }) => {
        for (;;) {
          const t = Date.now();
          while (Date.now() - t < ${ms}) {}
          await tools.list_issues();
        }
      };`,
      { state: {}, times, host },
    );
  setScriptSliceMs();
  const started = performance.now();
  const stretch = await failure(busy(SCRIPT_LIMITS.sliceMs * 30));
  expect(stretch.code).toBe("script.limit");
  expect(stretch.message).toContain(`${SCRIPT_LIMITS.sliceMs} ms without a break`);
  // Stopped inside the stretch, not after it: far from its end, so a busy runner's own pauses don't count as it.
  expect(performance.now() - started).toBeLessThan(SCRIPT_LIMITS.sliceMs * 30);
  // Stretches under it, the firing's own time still runs out, before its calls do. The slice is relaxed again so a
  // pause of the runner's own can't stretch one of these past it: only the total can end the firing.
  setScriptSliceMs(SCRIPT_LIMITS.wallMs);
  const under = SCRIPT_LIMITS.sliceMs / 2;
  expect(SCRIPT_LIMITS.cpuMs / under).toBeLessThan(SCRIPT_LIMITS.calls);
  const total = await failure(busy(under));
  expect(total.code).toBe("script.limit");
  expect(total.message).toContain(`${SCRIPT_LIMITS.cpuMs} ms of its own time`);
});

test("calls go out a few at a time", async () => {
  const { host, most } = hostOf({
    list_issues: async () => {
      await Bun.sleep(5);
      return issues([1]);
    },
  });
  const run = await runScript(
    `export default async ({ tools, report }) => {
      const all = await Promise.all(Array.from({ length: 10 }, () => tools.list_issues()));
      return report("read " + all.length);
    }`,
    { state: {}, times, host },
  );
  expect(run.ending).toEqual({ kind: "report", message: "read 10" });
  expect(run.calls).toHaveLength(10);
  expect(most()).toBeLessThanOrEqual(SCRIPT_LIMITS.callsAtOnce);
});

test("ai.choose asks the judge for one of the choices, and is missing where there is none", async () => {
  const asked: unknown[] = [];
  const { host } = hostOf({});
  const judged: ScriptHost = {
    ...host,
    choose: async (question, choices, facts) => {
      asked.push({ question, choices, facts });
      return "urgent";
    },
  };
  const script = `export default async ({ ai, report }) =>
    report(await ai.choose("Is this urgent?", ["urgent", "later"], { title: "Payments down" }))`;
  const run = await runScript(script, { state: {}, times, host: judged });
  expect(run.ending).toEqual({ kind: "report", message: "urgent" });
  expect(asked).toEqual([
    { question: "Is this urgent?", choices: ["urgent", "later"], facts: { title: "Payments down" } },
  ]);
  const without = await failure(runScript(script, { state: {}, times, host }));
  expect(without.message).toContain("ai.choose is not available");
  const one = await failure(
    runScript(`export default async ({ ai }) => ai.choose("Ok?", ["yes"])`, { state: {}, times, host: judged }),
  );
  expect(one.message).toContain("2 to 8 distinct choices");
});

test("a stop ends it at once", async () => {
  const stop = new AbortController();
  const { host } = hostOf({
    list_issues: async () => {
      stop.abort();
      await Bun.sleep(50);
      return issues([1]);
    },
  });
  const stopped = await failure(runScript(WATCH, { state: {}, times, host: { ...host, signal: stop.signal } }));
  expect(stopped.code).toBe("script.stopped");
});

test("the script reaches nothing of the host but its tools", async () => {
  const { host } = hostOf({});
  const run = await runScript(
    `export default async ({ report, now, dueAt, lastRunAt }) => report([
      typeof fetch, typeof require, typeof process, typeof Bun, typeof globalThis.__hostCall,
      typeof globalThis.__hostChoose, typeof setTimeout, now, dueAt, String(lastRunAt),
    ].join(","))`,
    { state: {}, times, host },
  );
  expect(run.ending).toEqual({
    kind: "report",
    message: `undefined,undefined,undefined,undefined,undefined,undefined,undefined,${times.now},${times.dueAt},null`,
  });
  // Its top level can't replace what runs it.
  const tampered = await runScript(
    `try { globalThis.__runScript = () => {}; } catch {}
    try { Object.defineProperty(globalThis, "__runScript", { value: () => {} }); } catch {}
    export default async ({ silent }) => silent("mine");`,
    { state: {}, times, host },
  );
  expect(tampered.ending).toEqual({ kind: "silent", note: "mine" });
});

test("what it logs comes back, with the calls it made, also when it fails", async () => {
  const { host } = hostOf({ list_issues: () => issues([4]) });
  const run = await runScript(
    `export default async ({ tools, silent }) => {
      const { issues } = (await tools.list_issues()).json();
      console.log("found", issues.length, { first: issues[0].id });
      return silent();
    }`,
    { state: {}, times, host },
  );
  expect(run.logs).toEqual(['found 1 {"first":4}']);
  const error = await failure(
    runScript(
      `export default async ({ tools }) => {
        await tools.list_issues();
        console.warn("about to fail");
        null.boom;
      }`,
      { state: {}, times, host },
    ),
  );
  expect(error.code).toBe("script.threw");
  expect(error.calls).toEqual(["list_issues"]);
  expect(error.logs).toEqual(["about to fail"]);
});

test("a broken limit can't be caught and ignored", async () => {
  const { host, seen } = hostOf({ list_issues: () => issues([1]) });
  const swallowed = await failure(
    runScript(
      `export default async ({ tools, silent }) => {
        for (let i = 0; i < ${SCRIPT_LIMITS.calls + 10}; i++) {
          try { await tools.list_issues(); } catch {}
        }
        return silent("fine");
      }`,
      { state: {}, times, host },
    ),
  );
  expect(swallowed.code).toBe("script.limit");
  expect(seen).toHaveLength(SCRIPT_LIMITS.calls);
  const caughtLoop = await failure(
    runScript("export default async ({ silent }) => { try { while (true) {} } catch {} return silent(); };", {
      state: {},
      times,
      host,
    }),
  );
  expect(caughtLoop.code).toBe("script.limit");
});

test("nothing it does outside its turn escapes the time limit", async () => {
  const { host } = hostOf({});
  // Its module's top level, an error whose words never end, a promise that never settles.
  const topLevel = await failure(
    runScript("while (true) {}\nexport default async ({ silent }) => silent();", { state: {}, times, host }),
  );
  expect(topLevel.code).toBe("script.limit");
  const endless = await failure(
    runScript("export default async () => { throw { get message() { for (;;) {} } }; };", { state: {}, times, host }),
  );
  expect(["script.limit", "script.threw"]).toContain(endless.code);
  const started = Date.now();
  const stuck = await failure(
    runScript("export default async () => { await new Promise(() => {}); };", { state: {}, times, host }),
  );
  expect(stuck.code).toBe("script.ending");
  expect(Date.now() - started).toBeLessThan(1_000);
});

test("source inspection requires reading text, data or json before returning", async () => {
  const { host } = hostOf({ list_issues: () => ({ ...issues([1]), data: { count: 1 } }) });
  for (const expression of ["answer.text", "answer.data", "answer.json()", "undefined", "answer"]) {
    const run = await runScript(
      `export default async ({ tools, state, silent }) => {
        const answer = await tools.list_issues();
        state.kept = ${expression};
        return silent("checked");
      }`,
      { state: {}, times, host },
    );
    // Serializing a discarded answer into state after the decision is too late.
    expect(run.readSource).toBe(expression.startsWith("answer."));
  }
});

test("an unfinished read invalidates every ending and is canceled before control returns", async () => {
  for (const ending of ['silent("nothing new")', 'report("no issues")', 'update({}, "none")']) {
    let cancelled = 0;
    const host: ScriptHost = {
      tools: ["list_issues", "other_read"],
      call: (name, _args, signal) =>
        name === "other_read"
          ? Promise.resolve(issues([]))
          : new Promise((resolve) => {
              signal.addEventListener(
                "abort",
                () => {
                  cancelled++;
                  resolve({ text: "cancelled", isError: true });
                },
                { once: true },
              );
            }),
    };
    const code = `export default async ({ tools, state, silent, report, update }) => {
      ["open"].forEach(async (status) => { await tools.list_issues({ status }); });
      await tools.other_read();
      state.cursor = "today";
      return ${ending};
    }`;
    const state = { cursor: "yesterday" };
    const widget = ending.startsWith("update") ? { shown: {} } : undefined;
    const error = await failure(runScript(code, { state, times, host, widget }));
    expect(error.code).toBe("script.ending");
    expect(error.message).toContain("before all its reads finished");
    expect(cancelled).toBe(1);
    expect(state.cursor).toBe("yesterday");
  }
});

test("caught parse errors cannot turn malformed or truncated answers into news or silence", async () => {
  for (const text of ["unavailable", '{"issues": [1, 2\n[truncated]']) {
    const { host } = hostOf({ list_issues: () => ({ text, isError: false }) });
    for (const ending of ['silent("none")', 'report("no issues")', 'escalate("check again")']) {
      const result = await runScript(
        `export default async ({ tools, state, silent, report, escalate }) => {
          try { (await tools.list_issues({})).json(); } catch { state.seen = []; }
          return ${ending};
        }`,
        { state: { seen: [1] }, times, host },
      );
      expect(result).toMatchObject({ ending: { kind: "escalate" }, state: { seen: [1] }, readFailed: true });
    }
  }
});

test("returning immediately after a call or with a choice still pending fails the attempt", async () => {
  const host: ScriptHost = {
    tools: ["list_issues"],
    call: async () => issues([]),
    choose: async () => "yes",
  };
  for (const call of ["tools.list_issues({})", 'ai.choose("Open?", ["yes", "no"], {})']) {
    const result = await failure(
      runScript(`export default async ({ tools, ai, silent }) => { ${call}; return silent("none"); }`, {
        state: {},
        times,
        host,
      }),
    );
    expect(result.code).toBe("script.ending");
  }
});
